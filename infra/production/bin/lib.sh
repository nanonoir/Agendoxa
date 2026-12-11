#!/usr/bin/env bash
# Shared helpers for the Agendoxa operational scripts (OPS-01/OPS-02).
# Sourced, not executed. Paths can be overridden for disposable environments.

set -Eeuo pipefail
umask 077

AGENDOXA_APP_ROOT="${AGENDOXA_APP_ROOT:-/srv/onflowlabs/apps/agendoxa}"
AGENDOXA_CONFIG_DIR="${AGENDOXA_CONFIG_DIR:-/etc/onflowlabs/apps/agendoxa}"
AGENDOXA_REPO_DIR="${AGENDOXA_REPO_DIR:-$AGENDOXA_APP_ROOT/repository}"
AGENDOXA_BACKUP_DIR="${AGENDOXA_BACKUP_DIR:-$AGENDOXA_APP_ROOT/backups}"
AGENDOXA_STATE_DIR="${AGENDOXA_STATE_DIR:-$AGENDOXA_APP_ROOT/state}"
AGENDOXA_PROJECT="${AGENDOXA_PROJECT:-agendoxa}"
AGENDOXA_PG_CONTAINER="${AGENDOXA_PG_CONTAINER:-${AGENDOXA_PROJECT}-postgres-1}"
AGENDOXA_DB_NETWORK="${AGENDOXA_DB_NETWORK:-${AGENDOXA_PROJECT}_database}"
AGENDOXA_DB_NAME="${AGENDOXA_DB_NAME:-agendoxa}"
export AGENDOXA_CONFIG_DIR

COMPOSE_FILE_PATH="${COMPOSE_FILE_PATH:-$AGENDOXA_REPO_DIR/infra/production/compose.yml}"
SQL_DIR="${SQL_DIR:-$AGENDOXA_REPO_DIR/infra/production/sql}"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

require_root() {
  [[ "$(id -u)" -eq 0 ]] || die "run as root (sudo): secrets are root-only"
}

require_sha() {
  [[ "${1:-}" =~ ^[0-9a-f]{40}$ ]] || die "expected a full 40-character Git SHA"
}

compose() {
  # Image tags need a release; default to the one currently recorded.
  if [[ -z "${AGENDOXA_RELEASE:-}" && -s "$AGENDOXA_STATE_DIR/current-release" ]]; then
    AGENDOXA_RELEASE="$(cat "$AGENDOXA_STATE_DIR/current-release")"
  fi
  AGENDOXA_RELEASE="${AGENDOXA_RELEASE:-none}" \
    docker compose -p "$AGENDOXA_PROJECT" -f "$COMPOSE_FILE_PATH" "$@"
}

# Read one KEY from an env file without sourcing it (values may contain shell
# metacharacters). Prints nothing when absent.
env_value() {
  local file="$1" key="$2"
  [[ -r "$file" ]] || return 0
  awk -v k="$key" 'index($0, k "=") == 1 { print substr($0, length(k) + 2); exit }' "$file"
}

# psql inside the PostgreSQL container as the bootstrap/owner role (local
# socket). Extra environment variables are forwarded by name only.
psql_bootstrap() {
  docker exec -i "$@" "$AGENDOXA_PG_CONTAINER" sh -c \
    'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
}

# Same, connected to the `postgres` maintenance database (create/rename the
# application database).
psql_maintenance() {
  docker exec -i "$AGENDOXA_PG_CONTAINER" sh -c \
    'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres'
}

# psql inside the PostgreSQL container as a named login over TCP loopback.
# The password travels in the environment of `docker exec`, never in argv.
psql_as() {
  local role="$1" password="$2"
  shift 2
  PGPASSWORD="$password" docker exec -i -e PGPASSWORD "$AGENDOXA_PG_CONTAINER" \
    psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$role" -d "$AGENDOXA_DB_NAME" "$@"
}

# One-off container on the database network; pass `--env-file ... IMAGE CMD...`.
run_api_tool() {
  docker run --rm --network "$AGENDOXA_DB_NETWORK" \
    --read-only --tmpfs /tmp:size=32m --cap-drop ALL \
    --security-opt no-new-privileges:true \
    -e NODE_ENV=production "$@"
}

ROLE_PASSWORD_KEYS=(DRIZZLE_PASSWORD JOBS_PASSWORD RUNTIME_PASSWORD
  AGENT_MIGRATOR_PASSWORD AGENT_RUNTIME_PASSWORD MAINTENANCE_PASSWORD CONSOLE_PASSWORD)

# Export role passwords from roles.env for 01-roles.sql (\getenv).
export_role_passwords() {
  local key value
  for key in "${ROLE_PASSWORD_KEYS[@]}"; do
    value="$(env_value "$AGENDOXA_CONFIG_DIR/roles.env" "$key")"
    [[ -n "$value" ]] || die "roles.env lacks $key (run configure.sh)"
    export "$key=$value"
  done
}

# Apply 01-roles.sql as the bootstrap role (roles, database and public ACLs).
apply_roles() {
  export_role_passwords
  local forward=() key
  for key in "${ROLE_PASSWORD_KEYS[@]}"; do forward+=(-e "$key"); done
  psql_bootstrap "${forward[@]}" <"$SQL_DIR/01-roles.sql"
}

image_revision() {
  docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$1" 2>/dev/null || true
}
