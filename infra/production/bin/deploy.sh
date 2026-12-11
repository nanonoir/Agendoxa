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
# Steps: protected backup -> stop API (single durable executor, no writes
# during migration) -> roles/ACLs -> Drizzle migrations -> business grants ->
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

install -d -m 0750 "$AGENDOXA_STATE_DIR"
previous="$(cat "$AGENDOXA_STATE_DIR/current-release" 2>/dev/null || echo none)"
log "deploying $sha (previous: $previous)"

compose up -d --wait postgres

backup="-"
if [[ "$skip_migrations" == false ]]; then
  backup="$("$(dirname "${BASH_SOURCE[0]}")/backup-db.sh" "pre-${sha:0:12}")"

  log "stopping API for the migration window"
  compose --profile app stop api >/dev/null 2>&1 || true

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
fi

log "starting API and web"
compose --profile app up -d --wait --no-deps api
compose --profile app up -d --wait --no-deps web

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
