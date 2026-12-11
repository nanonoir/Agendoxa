#!/usr/bin/env bash
# External smoke test through the public edge (OPS-01/OPS-02). Run from any
# machine with curl:
#
#   infra/production/bin/smoke.sh https://agendoxa.onflowlabs.com
#
# Checks HTTPS, HSTS, same-origin routing, private-route cache policy, the
# blocked internal webhook path and that origin-only paths are not exposed.
# It does not log in and creates no data.
set -Euo pipefail

base="${1:?usage: smoke.sh <https-origin>}"
base="${base%/}"
failures=0

check() {
  local name="$1" expected="$2" actual="$3"
  if [[ "$actual" =~ $expected ]]; then
    printf 'ok    %-44s %s\n' "$name" "$actual"
  else
    printf 'FAIL  %-44s got %q, expected /%s/\n' "$name" "$actual" "$expected"
    failures=$((failures + 1))
  fi
}

# Disposable staging uses a locally issued certificate and has no HTTP edge:
# SMOKE_STAGING=1 adds --insecure and skips the HTTP->HTTPS redirect check.
curl_args=(-s --max-time 15)
[[ "${SMOKE_STAGING:-0}" == 1 ]] && curl_args+=(--insecure)

status() { curl "${curl_args[@]}" -o /dev/null -w '%{http_code}' "$@"; }
header() { curl "${curl_args[@]}" -D - -o /dev/null "${@:2}" | tr -d '\r' | awk -v h="$1" 'tolower($1) == tolower(h) ":" { $1 = ""; sub(/^ /, ""); print; exit }'; }

check "home page" '^200$' "$(status "$base/")"
if [[ "${SMOKE_STAGING:-0}" != 1 ]]; then
  check "http redirects to https" '^30[18]$' "$(status "http://${base#https://}/")"
fi
check "HSTS header" 'max-age=[1-9][0-9]*' "$(header strict-transport-security "$base/")"
check "public API routed to NestJS" '^(200|404)$' "$(status "$base/api/v1/public/businesses/onflowlabs")"
check "public API problem content type" 'application/(problem\+)?json' "$(header content-type "$base/api/v1/public/businesses/__missing__")"
check "session without cookie is rejected" '^401$' "$(status "$base/api/v1/session")"
check "session response not cached" 'no-store' "$(header cache-control "$base/api/v1/session")"
check "CRM login page not cached" 'no-store' "$(header cache-control "$base/login")"
check "API not served from edge cache" '^(|DYNAMIC|BYPASS|MISS)$' "$(header cf-cache-status "$base/api/v1/session")"
check "WAHA webhook blocked at the edge" '^404$' "$(status -X POST -H 'content-type: application/json' --data '{}' "$base/api/v1/webhooks/waha/00000000-0000-0000-0000-000000000000")"
check "API liveness not public" '^404$' "$(status "$base/health")"
check "cross-origin login rejected" '^(400|403)$' "$(status -X POST -H 'origin: https://evil.example' -H 'content-type: application/json' --data '{}' "$base/api/v1/session")"

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "all checks passed"
