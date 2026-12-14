#!/usr/bin/env bash
# Generate missing secrets and render the runtime env files (OPS-01).
#
#   sudo infra/production/bin/configure.sh
#
# Idempotent. Existing secrets are never replaced; only absent keys are
# appended. Derived files (api.env, web.env, agent-checkpoints.env,
# maintenance.env, console.env) are re-rendered from the versioned templates in
# infra/production/env and the canonical secret files:
#
#   roles.env                 role passwords (bootstrap-only knowledge)
#   database-runtime.env      runtime DATABASE_URL (existing)
#   messaging.env             MESSAGING_CREDENTIALS_KEY
#   tenants/qualification/credentials.env   plain WAHA_API_KEY (existing)
#
# Set AGENDOXA_PUBLIC_ORIGIN to override the public origin (disposable staging).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

templates="$AGENDOXA_REPO_DIR/infra/production/env"
config="$AGENDOXA_CONFIG_DIR"
install -d -m 0700 -o root -g root "$config"

append_secret() {
  local file="$1" key="$2" bytes="$3"
  touch "$file"
  chmod 0600 "$file"
  if [[ -z "$(env_value "$file" "$key")" ]]; then
    printf '%s=%s\n' "$key" "$(openssl rand -hex "$bytes")" >>"$file"
    log "generated $key in $(basename "$file")"
  fi
}

pg_url() { printf 'postgresql://%s:%s@postgres:5432/%s' "$1" "$2" "$AGENDOXA_DB_NAME"; }
role_pw() { env_value "$config/roles.env" "$1"; }

# Write a file only when it does not exist yet (clean installation).
create_once() {
  local target="$1"
  shift
  [[ -e "$target" ]] && return 0
  install -d -m 0700 "$(dirname "$target")"
  printf '%s\n' "$@" >"$target"
  chmod 0600 "$target"
  log "created $(basename "$target")"
}

# Base PostgreSQL bootstrap (owner/superuser of the cluster).
create_once "$config/postgres.env" \
  "POSTGRES_USER=agendoxa_bootstrap" \
  "POSTGRES_DB=$AGENDOXA_DB_NAME" \
  "POSTGRES_PASSWORD=$(openssl rand -hex 24)"

for key in "${ROLE_PASSWORD_KEYS[@]}"; do
  append_secret "$config/roles.env" "$key" 24
done
append_secret "$config/messaging.env" MESSAGING_CREDENTIALS_KEY 32

create_once "$config/drizzle.env" \
  "DATABASE_URL=$(pg_url agendoxa_migrator "$(role_pw DRIZZLE_PASSWORD)")"
create_once "$config/jobs.env" \
  "PGBOSS_DATABASE_URL=$(pg_url agendoxa_jobs_migrator "$(role_pw JOBS_PASSWORD)")" \
  "PGBOSS_SCHEMA=pgboss"
create_once "$config/database-runtime.env" \
  "DATABASE_URL=$(pg_url agendoxa_runtime "$(role_pw RUNTIME_PASSWORD)")"

# WAHA (single OnflowLabs instance): plain key for the API, SHA-512 hash for WAHA.
waha_dir="$config/tenants/qualification"
if [[ ! -e "$waha_dir/credentials.env" ]]; then
  waha_plain="$(openssl rand -hex 32)"
  create_once "$waha_dir/credentials.env" "WAHA_API_KEY=$waha_plain"
  create_once "$waha_dir/waha.env" \
    "WAHA_API_KEY=sha512:$(printf '%s' "$waha_plain" | sha512sum | cut -d' ' -f1)" \
    "WHATSAPP_DEFAULT_ENGINE=GOWS" \
    "WAHA_DASHBOARD_ENABLED=false" \
    "WHATSAPP_SWAGGER_ENABLED=false" \
    "WAHA_APPS_ENABLED=false"
fi

runtime_url="$(env_value "$config/database-runtime.env" DATABASE_URL)"
[[ -n "$runtime_url" ]] || runtime_url="$(pg_url agendoxa_runtime "$(role_pw RUNTIME_PASSWORD)")"
waha_key="$(env_value "$config/tenants/qualification/credentials.env" WAHA_API_KEY)"
[[ -n "$waha_key" ]] || die "tenants/qualification/credentials.env lacks WAHA_API_KEY"

declare -A values=(
  [DATABASE_URL]="$runtime_url"
  [MESSAGING_CREDENTIALS_KEY]="$(env_value "$config/messaging.env" MESSAGING_CREDENTIALS_KEY)"
  [WAHA_API_KEY]="$waha_key"
  [AGENT_CHECKPOINT_DATABASE_URL]="$(pg_url agendoxa_agent_runtime "$(role_pw AGENT_RUNTIME_PASSWORD)")"
)
# Conversational agent (functional pilot D9/D16). The operator writes
# agent.env (root:root 0600) with GROQ_API_KEY and AGENT_PRODUCTION_TENANT_IDS;
# without it every model stays off (fake resolves to `disabled` in production).
agent_env="$config/agent.env"
if [[ -s "$agent_env" ]]; then
  [[ "$(stat -c '%a %U' "$agent_env")" == "600 root" ]] || die "agent.env must be root:root 0600"
  values[GROQ_API_KEY]="$(env_value "$agent_env" GROQ_API_KEY)"
  values[AGENT_PRODUCTION_TENANT_IDS]="$(env_value "$agent_env" AGENT_PRODUCTION_TENANT_IDS)"
  [[ -n "${values[GROQ_API_KEY]}" && -n "${values[AGENT_PRODUCTION_TENANT_IDS]}" ]] \
    || die "agent.env lacks GROQ_API_KEY or AGENT_PRODUCTION_TENANT_IDS"
else
  values[AGENT_PROVIDER]=fake
  values[AGENT_MODEL]=scripted-v1
  values[AGENT_PROFILE]=direct
  values[GROQ_API_KEY]=""
  values[AGENT_PRODUCTION_TENANT_IDS]=""
fi
if [[ -n "${AGENDOXA_PUBLIC_ORIGIN:-}" ]]; then
  values[IDENTITY_PUBLIC_ORIGIN]="$AGENDOXA_PUBLIC_ORIGIN"
  values[CRM_ALLOWED_ORIGIN]="$AGENDOXA_PUBLIC_ORIGIN"
fi

# Render a template: comments and blank lines dropped, listed keys replaced.
render() {
  local template="$1" target="$2" tmp line key
  tmp="$(mktemp "$config/.render.XXXXXX")"
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[A-Z][A-Z0-9_]*= ]] || continue
    key="${line%%=*}"
    if [[ -v "values[$key]" ]]; then
      printf '%s=%s\n' "$key" "${values[$key]}"
    else
      printf '%s\n' "$line"
    fi
  done <"$template" >"$tmp"
  if grep -q '=<' "$tmp"; then
    rm -f "$tmp"
    die "unresolved placeholder in $(basename "$target")"
  fi
  chmod 0600 "$tmp"
  mv -f "$tmp" "$target"
  log "rendered $(basename "$target")"
}

render "$templates/api.env.example" "$config/api.env"
render "$templates/web.env.example" "$config/web.env"

write_file() {
  local target="$1"
  shift
  printf '%s\n' "$@" >"$target.tmp"
  chmod 0600 "$target.tmp"
  mv -f "$target.tmp" "$target"
  log "rendered $(basename "$target")"
}

write_file "$config/agent-checkpoints.env" \
  "AGENT_CHECKPOINT_PROVISION_URL=$(pg_url agendoxa_agent_migrator "$(role_pw AGENT_MIGRATOR_PASSWORD)")" \
  "AGENT_CHECKPOINT_RUNTIME_ROLE=agendoxa_agent_runtime"
write_file "$config/maintenance.env" \
  "IDEMPOTENCY_PURGE_DATABASE_URL=$(pg_url agendoxa_maintenance "$(role_pw MAINTENANCE_PASSWORD)")"
write_file "$config/console.env" \
  "DATABASE_URL=$(pg_url agendoxa_console "$(role_pw CONSOLE_PASSWORD)")"
