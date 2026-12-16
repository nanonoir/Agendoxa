#!/usr/bin/env bash
# Environment and API stop gates of deploy.sh.
#
#   bash infra/production/test/deploy-stop-check.sh
#
# Runs the real deploy.sh and lib.sh from a temporary copy, with stubbed
# docker, git, id, install, systemctl and backup-db.sh. No root, Docker or database.
set -euo pipefail

bin="$(cd "$(dirname "${BASH_SOURCE[0]}")/../bin" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

sha="$(printf 'a%.0s' {1..40})"
previous="$(printf 'b%.0s' {1..40})"
mkdir -p "$work/bin" "$work/stubs" "$work/config" "$work/sql"
cp "$bin/deploy.sh" "$bin/lib.sh" "$work/bin/"

stub() { cat >"$1" && chmod +x "$1"; }

stub "$work/bin/backup-db.sh" <<'STUB'
#!/usr/bin/env bash
echo "backup-db.sh $*" >>"$CALLS"
echo /stub/backup.dump
STUB

stub "$work/stubs/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker release=${AGENDOXA_RELEASE:-} $*" >>"$CALLS"
case "$*" in
  "image inspect"*) echo "${@: -1}" | cut -d: -f2 ;;
  *" ps --status running -q api") printf '%s' "$PS_OUTPUT"; exit "$PS_STATUS" ;;
  "exec "*" -tA "*) cat >/dev/null; echo 0 ;; # writer sessions
  "exec "*) cat >/dev/null ;;
esac
STUB

stub "$work/stubs/git" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *"rev-parse HEAD") echo "$STUB_SHA" ;;
esac
STUB

stub "$work/stubs/id" <<'STUB'
#!/usr/bin/env bash
echo 0
STUB

stub "$work/stubs/install" <<'STUB'
#!/usr/bin/env bash
mkdir -p "${@: -1}" # `install -d -m` cannot chmod on some Git Bash mounts
STUB

stub "$work/stubs/systemctl" <<'STUB'
#!/usr/bin/env bash
echo "systemctl $*" >>"$CALLS"
STUB

mkdir -p "$work/infra/production/env"
cat >"$work/infra/production/env/api.env.example" <<'ENV'
AGENT_BOOKING_CHANGES_ENABLED=true
GROQ_API_KEY=template-placeholder
# OPTIONAL_KEY=ignored
ENV

for file in web.env drizzle.env jobs.env agent-checkpoints.env; do
  echo STUB=1 >"$work/config/$file"
done
for key in DRIZZLE JOBS RUNTIME AGENT_MIGRATOR AGENT_RUNTIME MAINTENANCE CONSOLE; do
  echo "${key}_PASSWORD=stub"
done >"$work/config/roles.env"
touch "$work/sql/01-roles.sql" "$work/sql/10-app-grants.sql" "$work/sql/20-jobs-grants.sql"

failures=0
check() { # description, command...
  local description="$1"
  shift
  if "$@"; then
    echo "  ok   $description"
  else
    echo "  FAIL $description"
    failures=$((failures + 1))
  fi
}
called() { grep -qF -- "$1" "$CALLS"; }
not_called() { ! called "$1"; }
logged() { grep -qF -- "$1" "$work/output"; }
not_logged() { ! logged "$1"; }

run_deploy() { # ps exit status, ps output
  rm -rf "$work/state"
  mkdir -p "$work/state"
  echo "$previous" >"$work/state/current-release"
  CALLS="$work/calls"
  : >"$CALLS"
  status=0
  PATH="$work/stubs:$PATH" CALLS="$CALLS" STUB_SHA="$sha" \
    PS_STATUS="$1" PS_OUTPUT="$2" \
    AGENDOXA_CONFIG_DIR="$work/config" AGENDOXA_STATE_DIR="$work/state" \
    AGENDOXA_REPO_DIR="$work" SQL_DIR="$work/sql" \
    COMPOSE_FILE_PATH="$work/compose.yml" \
    bash "$work/bin/deploy.sh" "$sha" >"$work/output" 2>&1 || status=$?
}

expect_abort() { # reason
  check "exits with status 1" test "$status" -eq 1
  check "logs the reason" logged "ERROR: $1; no migration was applied"
  check "does not run backup-db.sh" not_called "backup-db.sh"
  check "does not apply roles or grants" not_called "docker release=$sha exec"
  check "does not run the Drizzle migration" not_called "db-migrate.mjs"
  check "restarts the previous release" called \
    "docker release=$previous compose -p agendoxa -f $work/compose.yml --profile app up -d --wait --no-deps api"
  check "restarts the maintenance timer" called \
    "systemctl start agendoxa-idempotency-purge.timer"
}

echo "missing active key aborts before cut-over"
cat >"$work/config/api.env" <<'ENV'
# AGENT_BOOKING_CHANGES_ENABLED=true
GROQ_API_KEY=
OPENAI_API_KEY=stub-operator-secret
ENV
run_deploy 0 ""
check "exits with status 1" test "$status" -eq 1
check "names the missing key" logged "missing keys in $work/config/api.env: AGENT_BOOKING_CHANGES_ENABLED."
check "does not show values" not_logged "stub-operator-secret"
check "does not stop the API or start PostgreSQL" not_called " compose "
check "does not stop timers" not_called "systemctl"
check "does not back up or migrate" not_called "backup-db.sh"
printf 'AGENT_BOOKING_CHANGES_ENABLED=false\n' >>"$work/config/api.env"

echo "compose ps fails with empty output"
run_deploy 1 ""
expect_abort "cannot verify that the API stopped"

echo "compose ps succeeds and the API is still running"
run_deploy 0 "0123456789ab"
expect_abort "API is still running"

echo "compose ps succeeds with empty output"
run_deploy 0 ""
check "exits with status 0" test "$status" -eq 0
check "preserves the value set by the operator" grep -qxF "AGENT_BOOKING_CHANGES_ENABLED=false" "$work/config/api.env"
check "runs backup-db.sh" called "backup-db.sh pre-${sha:0:12}"
check "runs the Drizzle migration" called "node ops/db-migrate.mjs"

if ((failures > 0)); then
  printf '\nlast run output:\n'
  cat "$work/output"
  echo "$failures check(s) failed"
  exit 1
fi
echo "all checks passed"
