#!/usr/bin/env bash
# Apply the versioned Cloudflare rules for the Agendoxa subdomain (ADR-0006).
#
#   CLOUDFLARE_ZONE_ID=<zone> infra/production/bin/apply-cloudflare-rules.sh [--validate-only]
#
# Requires the official `cf` CLI authenticated for the account (cf auth login).
# For each phase in infra/production/cloudflare/rules.json it reads the zone
# entry point, keeps every rule that is not Agendoxa's (ref not starting with
# `agendoxa-`), replaces Agendoxa's rules with the versioned ones and writes the
# result back. Rules of other projects in the same zone are never modified.
set -Eeuo pipefail

zone="${CLOUDFLARE_ZONE_ID:?set CLOUDFLARE_ZONE_ID}"
rules_file="$(dirname "${BASH_SOURCE[0]}")/../cloudflare/rules.json"
validate=()
[[ "${1:-}" == "--validate-only" ]] && validate=(--validate-only)

# `tr -d '\r'` keeps the script usable with Windows builds of jq.
for phase in $(jq -r 'keys[]' "$rules_file" | tr -d '\r'); do
  current="$(cf rulesets entrypoint get "$phase" --zone "$zone" 2>/dev/null || echo '{}')"
  body="$(jq -n --argjson current "$current" --argjson ours "$(jq --arg p "$phase" '.[$p]' "$rules_file")" '
    {
      rules: (
        [($current.rules // [])[]
          | select((.ref // "") | startswith("agendoxa-") | not)
          | {ref, description, expression, action, action_parameters, ratelimit, enabled}
          | with_entries(select(.value != null))]
        + $ours
      )
    }')"
  echo "== $phase: $(jq '.rules | length' <<<"$body") rule(s)" >&2
  cf rulesets entrypoint update "$phase" --zone "$zone" --body "$body" "${validate[@]}" \
    | jq -c '{phase: .phase, rules: [.rules[]? | {ref, action, enabled}]}'
done
