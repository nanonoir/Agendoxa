#!/usr/bin/env bash
# Fill one existing demo business with synthetic data (docs/references/demo-tenant.md).
#
#   sudo infra/production/bin/demo-tenant.sh <slug>
#   sudo DEMO_SEED_EDITION=2 infra/production/bin/demo-tenant.sh <slug>
#
# Only with the approval recorded in the deployment runbook, and never on a
# business with real customers. The business must already exist (operator
# console, "Create business").
#
# Steps: ask for the slug again on a terminal -> protected backup
# (backup-db.sh pre-demo-<slug>), abort if it fails -> ops/demo-tenant.mjs in
# the current release image with the runtime credential (database-runtime.env,
# agendoxa_runtime: DML, no DDL), without stopping the API: the executor takes
# the same tenant row lock as the API and writes in one transaction -> record
# the run in releases.log. Prints and records no credentials or database URLs.
# Optional DEMO_STAFF_PASSWORD and DEMO_EVALUATOR_PASSWORD are forwarded by name
# from the environment (never as arguments); keep them with sudo --preserve-env.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

(($# == 1)) || die "usage: demo-tenant.sh <slug>"
slug="$1"
# Same pattern as the executor; the length keeps the backup label valid.
[[ "$slug" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#slug} -le 64 ]] || die "invalid slug"
edition="${DEMO_SEED_EDITION:-1}"
[[ "$edition" =~ ^[1-9][0-9]{0,3}$ ]] || die "DEMO_SEED_EDITION must be a positive integer"

release="$(cat "$AGENDOXA_STATE_DIR/current-release" 2>/dev/null || true)"
require_sha "$release"
image="agendoxa-api:$release"
[[ "$(image_revision "$image")" == "$release" ]] || die "$image missing or not labelled $release"

runtime_env="$AGENDOXA_CONFIG_DIR/database-runtime.env"
[[ -s "$runtime_env" ]] || die "missing $runtime_env (run configure.sh)"
# Checked without printing it: the runtime principal, never the migrator.
[[ "$(env_value "$runtime_env" DATABASE_URL)" =~ ^postgres(ql)?://agendoxa_runtime: ]] \
  || die "$runtime_env does not hold the agendoxa_runtime credential"

# Typed confirmation on a terminal; DEMO_SEED_CONFIRM is never read from the caller.
[[ -t 0 ]] || die "an interactive terminal is required to confirm the slug"
read -r -p "Demo data for \"$slug\" (edition $edition, release ${release:0:12}). Type the slug again to confirm: " confirm \
  || die "no confirmation; nothing was changed"
[[ "$confirm" == "$slug" ]] || die "confirmation does not match; nothing was changed"

backup="$("$(dirname "${BASH_SOURCE[0]}")/backup-db.sh" "pre-demo-$slug")" \
  || die "backup failed; nothing was changed"
log "backup: $backup"

log "provisioning demo data for $slug (edition $edition) with release $release"
status=0
DEMO_TENANT_SLUG="$slug" DEMO_SEED_CONFIRM="$confirm" DEMO_SEED_EDITION="$edition" \
  run_api_tool --env-file "$runtime_env" --no-healthcheck \
  -e DEMO_TENANT_SLUG -e DEMO_SEED_CONFIRM -e DEMO_SEED_EDITION \
  -e DEMO_STAFF_PASSWORD -e DEMO_EVALUATOR_PASSWORD \
  "$image" node ops/demo-tenant.mjs || status=$?

result=ok
((status == 0)) || result="failed(exit=$status)"
install -d -m 0750 "$AGENDOXA_STATE_DIR"
printf '%s demo-tenant release=%s slug=%s edition=%s backup=%s result=%s\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$release" "$slug" "$edition" "$backup" "$result" \
  >>"$AGENDOXA_STATE_DIR/releases.log"

((status == 0)) || die "demo provisioning failed; its transaction rolled back. Backup: $backup"
log "demo data for $slug is in place; verify it as in docs/references/deployment-runbook.md"
