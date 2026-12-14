#!/usr/bin/env bash
# Fill one existing demo business with synthetic data (docs/references/demo-tenant.md).
#
#   sudo infra/production/bin/demo-tenant.sh <slug>
#   sudo DEMO_ADOPT_CONFIG=true infra/production/bin/demo-tenant.sh <slug>
#   sudo DEMO_SEED_EDITION=2 infra/production/bin/demo-tenant.sh <slug>
#
# Only with the approval recorded in the deployment runbook, and never on a
# business with real customers. The business must already exist (operator
# console, "Create business").
#
# Steps: ask for the slug again on a terminal -> protected backup
# (backup-db.sh pre-demo-<slug>), abort if it fails -> dry run of
# ops/demo-tenant.mjs, abort if it refuses -> real run -> sign the evaluator in
# against the running API and check its permissions -> record the run in
# releases.log. The runs use the current release image with the runtime
# credential (database-runtime.env, agendoxa_runtime: DML, no DDL) without
# stopping the API: the executor takes the same tenant row lock as the API and
# writes in one transaction. Prints and records no passwords or database URLs.
#
# DEMO_EVALUATOR_PASSWORD (required) and DEMO_STAFF_PASSWORD (optional) are
# asked for without echo when unset, and reach the container by name, never as
# arguments. DEMO_ADOPT_CONFIG=true replaces different business hours and
# disables the deposit. DEMO_SEED_DRY_RUN=true stops after the dry run.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

(($# == 1)) || die "usage: demo-tenant.sh <slug>"
slug="$1"
# Same pattern as the executor; the length keeps the backup label valid.
[[ "$slug" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#slug} -le 64 ]] || die "invalid slug"
edition="${DEMO_SEED_EDITION:-1}"
[[ "$edition" =~ ^[1-9][0-9]{0,3}$ ]] || die "DEMO_SEED_EDITION must be a positive integer"
adopt="${DEMO_ADOPT_CONFIG:-false}"
[[ "$adopt" =~ ^(true|false)$ ]] || die "DEMO_ADOPT_CONFIG must be true or false"
dry_only="${DEMO_SEED_DRY_RUN:-false}"
[[ "$dry_only" =~ ^(true|false)$ ]] || die "DEMO_SEED_DRY_RUN must be true or false"

release="$(cat "$AGENDOXA_STATE_DIR/current-release" 2>/dev/null || true)"
require_sha "$release"
image="agendoxa-api:$release"
[[ "$(image_revision "$image")" == "$release" ]] || die "$image missing or not labelled $release"
# An older executor ignores DEMO_SEED_DRY_RUN and would write during the dry run.
run_api_tool --no-healthcheck "$image" grep -q DEMO_SEED_DRY_RUN \
  /repo/packages/database/dist/demo-tenant-command.js \
  || die "release ${release:0:12} has no dry run support; deploy a newer release first"

runtime_env="$AGENDOXA_CONFIG_DIR/database-runtime.env"
[[ -s "$runtime_env" ]] || die "missing $runtime_env (run configure.sh)"
# Checked without printing it: the runtime principal, never the migrator.
[[ "$(env_value "$runtime_env" DATABASE_URL)" =~ ^postgres(ql)?://agendoxa_runtime: ]] \
  || die "$runtime_env does not hold the agendoxa_runtime credential"
# Sign-in requires the API's exact public origin, also on the internal network.
origin="$(env_value "$AGENDOXA_CONFIG_DIR/api.env" IDENTITY_PUBLIC_ORIGIN)"
[[ -n "$origin" ]] || die "api.env lacks IDENTITY_PUBLIC_ORIGIN (run configure.sh)"

# Typed confirmation on a terminal; DEMO_SEED_CONFIRM is never read from the caller.
[[ -t 0 ]] || die "an interactive terminal is required to confirm the slug"
read -r -p "Demo data for \"$slug\" (edition $edition, release ${release:0:12}, adopt config: $adopt). Type the slug again to confirm: " confirm \
  || die "no confirmation; nothing was changed"
[[ "$confirm" == "$slug" ]] || die "confirmation does not match; nothing was changed"

if [[ -z "${DEMO_EVALUATOR_PASSWORD:-}" ]]; then
  IFS= read -r -s -p "Evaluator password: " DEMO_EVALUATOR_PASSWORD || true
  printf '\n' >&2
fi
[[ -n "${DEMO_EVALUATOR_PASSWORD:-}" ]] \
  || die "the evaluator password is required; nothing was changed"
if [[ -z "${DEMO_STAFF_PASSWORD+set}" ]]; then
  IFS= read -r -s -p "Staff password (empty to leave it as is): " DEMO_STAFF_PASSWORD || true
  printf '\n' >&2
fi
export DEMO_EVALUATOR_PASSWORD DEMO_STAFF_PASSWORD="${DEMO_STAFF_PASSWORD:-}"

backup="$("$(dirname "${BASH_SOURCE[0]}")/backup-db.sh" "pre-demo-$slug")" \
  || die "backup failed; nothing was changed"
log "backup: $backup"

record() {
  install -d -m 0750 "$AGENDOXA_STATE_DIR"
  printf '%s demo-tenant release=%s slug=%s edition=%s adopt=%s backup=%s %s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$release" "$slug" "$edition" "$adopt" "$backup" "$1" \
    >>"$AGENDOXA_STATE_DIR/releases.log"
}

# One run of the executor; extra `docker run` options come as arguments.
executor() {
  DEMO_TENANT_SLUG="$slug" DEMO_SEED_CONFIRM="$confirm" DEMO_SEED_EDITION="$edition" \
    DEMO_ADOPT_CONFIG="$adopt" \
    run_api_tool --env-file "$runtime_env" --no-healthcheck \
    -e DEMO_TENANT_SLUG -e DEMO_SEED_CONFIRM -e DEMO_SEED_EDITION -e DEMO_ADOPT_CONFIG \
    -e DEMO_STAFF_PASSWORD -e DEMO_EVALUATOR_PASSWORD \
    "$@" "$image" node ops/demo-tenant.mjs
}

log "dry run for $slug (edition $edition) with release $release"
status=0
plan="$(executor -e DEMO_SEED_DRY_RUN=true)" || status=$?
if ((status != 0)); then
  record "result=refused(dry-run,exit=$status)"
  die "the dry run refused (reason above); nothing was changed"
fi
printf '%s\n' "$plan"
if [[ "$dry_only" == true ]]; then
  record "result=dry-run report=$plan"
  log "dry run only; nothing was changed"
  exit 0
fi

log "provisioning demo data for $slug"
summary="$(executor)" || status=$?
if ((status != 0)); then
  record "result=failed(exit=$status)"
  die "demo provisioning failed; its transaction rolled back. Backup: $backup"
fi
printf '%s\n' "$summary"

# The API answers on the database network by its Compose service name.
log "verifying the evaluator sign-in"
executor -e DEMO_VERIFY=true -e DEMO_VERIFY_API_URL=http://api:3001 \
  -e "DEMO_VERIFY_ORIGIN=$origin" || status=$?
if ((status != 0)); then
  record "result=ok verify=failed(exit=$status) report=$summary"
  die "the data was written but the evaluator check failed (reason above). Backup: $backup"
fi
record "result=ok verify=ok report=$summary"
log "demo data for $slug is in place and the evaluator can sign in"
