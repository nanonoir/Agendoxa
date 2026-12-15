#!/usr/bin/env bash
# Coordinated release of one approved commit (OPS-02).
#
#   sudo infra/production/bin/deploy.sh <sha> [--skip-migrations]
#
# Preconditions (see docs/references/deployment-runbook.md):
#   - images agendoxa-api:<sha> and agendoxa-web:<sha> loaded and labelled <sha>;
#   - the repository checkout is clean and detached at <sha> (this script and
#     the SQL/compose files come from the same commit as the images);
#   - configure.sh has rendered the env files.
#
# Steps: stop API and maintenance timer -> verify no writer session remains
# (abort and restart the previous release otherwise) -> cut-over backup ->
# roles/ACLs -> Drizzle migrations -> business grants ->
# pg-boss migration -> pg-boss grants -> LangGraph checkpoint provisioning ->
# start API and web -> connector -> internal smoke checks -> record release.
# --skip-migrations starts <sha> against the current schema (rollback to a
# schema-compatible release, or after restore-db.sh).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

sha="${1:-}"
require_sha "$sha"
skip_migrations=false
[[ "${2:-}" == "--skip-migrations" ]] && skip_migrations=true

export AGENDOXA_RELEASE="$sha"
api_image="agendoxa-api:$sha"
web_image="agendoxa-web:$sha"
config="$AGENDOXA_CONFIG_DIR"

[[ "$(image_revision "$api_image")" == "$sha" ]] || die "$api_image missing or not labelled $sha"
[[ "$(image_revision "$web_image")" == "$sha" ]] || die "$web_image missing or not labelled $sha"
[[ "$(git -C "$AGENDOXA_REPO_DIR" rev-parse HEAD)" == "$sha" ]] || die "repository checkout is not at $sha"
[[ -z "$(git -C "$AGENDOXA_REPO_DIR" status --porcelain)" ]] || die "repository checkout is not clean"
for file in api.env web.env drizzle.env jobs.env agent-checkpoints.env roles.env; do
  [[ -s "$config/$file" ]] || die "missing $config/$file (run configure.sh)"
done

# Compare key names only. api.env can keep operator overrides or extra keys.
api_template="$AGENDOXA_REPO_DIR/infra/production/env/api.env.example"
missing_api_keys="$(
  awk '
    /^[[:blank:]]*(export[[:blank:]]+)?[A-Za-z_][A-Za-z0-9_]*[[:blank:]]*=/ {
      key = $0
      sub(/=.*/, "", key)
      sub(/^[[:blank:]]*(export[[:blank:]]+)?/, "", key)
      sub(/[[:blank:]]+$/, "", key)
      if (FILENAME == ARGV[1]) required[key] = 1
      else delete required[key]
    }
    END { for (key in required) print key }
  ' "$api_template" "$config/api.env" | LC_ALL=C sort
)" || die "cannot compare $config/api.env with $api_template"
[[ -z "$missing_api_keys" ]] || die "missing keys in $config/api.env: ${missing_api_keys//$'\n'/, }. Add them before deploying (deployment-runbook.md#5-release)."

install -d -m 0750 "$AGENDOXA_STATE_DIR"
previous="$(cat "$AGENDOXA_STATE_DIR/current-release" 2>/dev/null || echo none)"
log "deploying $sha (previous: $previous)"

compose up -d --wait postgres

# Roles that write business, jobs or checkpoint data. The cut-over backup is
# only valid once none of them holds a session (functional pilot SPEC-05).
writer_sessions() {
  docker exec -i "$AGENDOXA_PG_CONTAINER" sh -c \
    'exec psql -X -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres' <<'SQL'
SELECT count(*) FROM pg_stat_activity
WHERE usename IN ('agendoxa_runtime', 'agendoxa_agent_runtime',
                  'agendoxa_console', 'agendoxa_maintenance');
SQL
}

# Before any migration: bring the previous release back (same schema) and stop.
abort_before_migration() {
  log "ERROR: $*; no migration was applied"
  if [[ "$previous" != none ]]; then
    log "restarting previous release $previous"
    AGENDOXA_RELEASE="$previous" compose --profile app up -d --wait --no-deps api \
      || log "previous API did not start; see deployment-runbook.md#rollback"
  fi
  systemctl start agendoxa-idempotency-purge.timer 2>/dev/null || true
  exit 1
}

backup="-"
if [[ "$skip_migrations" == false ]]; then
  log "stopping API and the maintenance timer (no writes during the cut-over)"
  systemctl stop agendoxa-idempotency-purge.timer agendoxa-idempotency-purge.service \
    2>/dev/null || true
  compose --profile app stop api || abort_before_migration "API did not stop"
  # A failed `ps` prints nothing: without its status it would read as "stopped".
  running="$(compose --profile app ps --status running -q api)" \
    || abort_before_migration "cannot verify that the API stopped"
  [[ -z "$running" ]] || abort_before_migration "API is still running"

  sessions=""
  for _ in $(seq 1 30); do
    sessions="$(writer_sessions)" || abort_before_migration "cannot inspect sessions"
    [[ "$sessions" == 0 ]] && break
    sleep 1
  done
  [[ "$sessions" == 0 ]] \
    || abort_before_migration "$sessions writer session(s) still open (operator console?)"

  backup="$("$(dirname "${BASH_SOURCE[0]}")/backup-db.sh" "pre-${sha:0:12}")" \
    || abort_before_migration "cut-over backup failed"

  # From here a failure leaves the API stopped and the backup as recovery point.
  trap 'log "ERROR: migration step failed; API left stopped. Recover with restore-db.sh $backup --confirm, then git -C $AGENDOXA_REPO_DIR checkout --detach $previous and deploy.sh $previous --skip-migrations (deployment-runbook.md#rollback)"' ERR

  log "roles and database ACLs"
  apply_roles

  log "Drizzle migrations"
  run_api_tool --env-file "$config/drizzle.env" "$api_image" node ops/db-migrate.mjs

  log "business grants"
  psql_as agendoxa_migrator "$(env_value "$config/roles.env" DRIZZLE_PASSWORD)" \
    <"$SQL_DIR/10-app-grants.sql"

  log "pg-boss migration"
  run_api_tool --env-file "$config/jobs.env" "$api_image" \
    node dist/platform/jobs/pg-boss-migrate.cli.js

  log "pg-boss grants"
  psql_as agendoxa_jobs_migrator "$(env_value "$config/roles.env" JOBS_PASSWORD)" \
    <"$SQL_DIR/20-jobs-grants.sql"

  log "LangGraph checkpoint provisioning"
  run_api_tool --env-file "$config/agent-checkpoints.env" "$api_image" \
    node dist/modules/agent/infrastructure/checkpoints/provision-cli.js
  trap - ERR
fi

log "starting API and web"
compose --profile app up -d --wait --no-deps api
compose --profile app up -d --wait --no-deps web
systemctl start agendoxa-idempotency-purge.timer 2>/dev/null || true

if [[ -s "$config/cloudflared/credentials.json" ]]; then
  log "starting tunnel connector"
  compose --profile edge up -d --no-deps cloudflared
fi

log "internal smoke checks"
docker run --rm --network "${AGENDOXA_PROJECT}_edge" --read-only --cap-drop ALL \
  --security-opt no-new-privileges:true --entrypoint node "$api_image" --input-type=module -e "
const checks = [
  ['http://agendoxa-api:3001/health', 200],
  ['http://agendoxa-web:3000/', 200],
  ['http://agendoxa-api:3001/api/v1/session', 401],
];
let failed = false;
for (const [url, expected] of checks) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  const ok = response.status === expected;
  failed ||= !ok;
  console.log((ok ? 'ok  ' : 'FAIL') + ' ' + response.status + ' ' + url);
}
process.exit(failed ? 1 : 0);
" || die "internal smoke checks failed; see docs/references/deployment-runbook.md#rollback"

printf '%s\n' "$sha" >"$AGENDOXA_STATE_DIR/current-release"
printf '%s release=%s previous=%s backup=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  "$sha" "$previous" "$backup" >>"$AGENDOXA_STATE_DIR/releases.log"
log "release $sha is running"
