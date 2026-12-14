#!/usr/bin/env bash
# Add the evaluation profile to an operating business (functional pilot SPEC-01).
#
#   sudo infra/production/bin/evaluation-profile.sh <slug>
#
# Unlike demo-tenant.sh it is meant for the operating business: it only adds
# fictitious customers and terminal bookings that ended at least a day ago,
# skips any time the business already occupies and never writes configuration,
# current or future occupancy, messages or jobs. It aborts without writes if
# the business lacks its Admin, a deposit-free policy or an active service on
# an active resource. A second run of the same edition writes nothing.
#
# Steps: confirm the slug on a terminal -> protected backup -> executor in the
# current release image with the runtime credential, without stopping the API
# (same tenant row lock and single transaction) -> record in releases.log.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

(($# == 1)) || die "usage: evaluation-profile.sh <slug>"
slug="$1"
[[ "$slug" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ && ${#slug} -le 64 ]] || die "invalid slug"
edition="${EVALUATION_EDITION:-1}"
[[ "$edition" =~ ^[1-9][0-9]{0,3}$ ]] || die "EVALUATION_EDITION must be a positive integer"

release="$(cat "$AGENDOXA_STATE_DIR/current-release" 2>/dev/null || true)"
require_sha "$release"
image="agendoxa-api:$release"
[[ "$(image_revision "$image")" == "$release" ]] || die "$image missing or not labelled $release"

runtime_env="$AGENDOXA_CONFIG_DIR/database-runtime.env"
[[ -s "$runtime_env" ]] || die "missing $runtime_env (run configure.sh)"
[[ "$(env_value "$runtime_env" DATABASE_URL)" =~ ^postgres(ql)?://agendoxa_runtime: ]] \
  || die "$runtime_env does not hold the agendoxa_runtime credential"

[[ -t 0 ]] || die "an interactive terminal is required to confirm the slug"
read -r -p "Evaluation profile for \"$slug\" (edition $edition, release ${release:0:12}). Type the slug again to confirm: " confirm \
  || die "no confirmation; nothing was changed"
[[ "$confirm" == "$slug" ]] || die "confirmation does not match; nothing was changed"

backup="$("$(dirname "${BASH_SOURCE[0]}")/backup-db.sh" "pre-eval-$slug")" \
  || die "backup failed; nothing was changed"
log "backup: $backup"

status=0
EVALUATION_TENANT_SLUG="$slug" EVALUATION_CONFIRM="$confirm" EVALUATION_EDITION="$edition" \
  run_api_tool --env-file "$runtime_env" --no-healthcheck \
  -e EVALUATION_TENANT_SLUG -e EVALUATION_CONFIRM -e EVALUATION_EDITION \
  "$image" node ops/evaluation-profile.mjs || status=$?

result=ok
((status == 0)) || result="failed(exit=$status)"
install -d -m 0750 "$AGENDOXA_STATE_DIR"
printf '%s evaluation-profile release=%s slug=%s edition=%s backup=%s result=%s\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$release" "$slug" "$edition" "$backup" "$result" \
  >>"$AGENDOXA_STATE_DIR/releases.log"

((status == 0)) || die "evaluation profile failed; its transaction rolled back. Backup: $backup"
log "evaluation profile for $slug is in place"
