#!/usr/bin/env bash
# Basic recovery: restore the application database from a backup directory
# written by backup-db.sh (OPS-02/OPS-03 partial scope).
#
#   sudo infra/production/bin/restore-db.sh <backup-dir> --confirm
#   sudo infra/production/bin/restore-db.sh <backup-dir> --rehearse
#
# --rehearse (functional pilot SPEC-05) restores into an isolated scratch
# database without stopping anything or swapping names, prints witness
# counts and the restored object privileges, the elapsed
# seconds (RTO input), then drops the scratch database.
#
# If the swap below fails halfway, the database named <db> may be missing or
# refuse connections: as bootstrap on `postgres`, rename the surviving
# <db>_before_restore_<ts> (or <db>_restore_<ts>) back to <db>, run
# `ALTER DATABASE <db> WITH ALLOW_CONNECTIONS true`, then apply_roles.
#
# Stops the application containers, restores into a fresh database created
# from template0 under a temporary name, swaps names only after a successful
# restore, and keeps the previous database renamed as
# <db>_before_restore_<timestamp> for manual inspection (never dropped here).
# Roles are not recreated: the target cluster must already have them
# (01-roles.sql). Start the release that matches the restored schema afterwards.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

backup="${1:?usage: restore-db.sh <backup-dir> --confirm|--rehearse}"
mode="${2:-}"
[[ "$mode" == "--confirm" || "$mode" == "--rehearse" ]] \
  || die "refusing to restore without --confirm (or --rehearse)"
[[ -f "$backup/database.dump" && -f "$backup/SHA256SUMS" ]] || die "not a backup directory"
(cd "$backup" && sha256sum --quiet --check SHA256SUMS) || die "backup integrity check failed"

db="$AGENDOXA_DB_NAME"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

if [[ "$mode" == "--rehearse" ]]; then
  scratch="${db}_rehearsal_${stamp,,}"
  started="$(date +%s)"
  drop_scratch() {
    psql_maintenance <<<"DROP DATABASE IF EXISTS \"$scratch\" WITH (FORCE);" || true
  }
  trap drop_scratch EXIT
  log "rehearsal: restoring into isolated $scratch"
  psql_maintenance <<<"CREATE DATABASE \"$scratch\" TEMPLATE template0 OWNER agendoxa_bootstrap;"
  docker exec -i "$AGENDOXA_PG_CONTAINER" sh -c \
    "exec pg_restore -U \"\$POSTGRES_USER\" -d '$scratch' --exit-on-error --no-password" \
    <"$backup/database.dump"
  # Witnesses: row counts and the effective runtime privileges after restore.
  docker exec -i "$AGENDOXA_PG_CONTAINER" sh -c \
    "exec psql -X -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d '$scratch'" <<'SQL'
SELECT 'tenants' AS witness, count(*)::text AS value FROM tenants
UNION ALL SELECT 'bookings', count(*)::text FROM bookings
UNION ALL SELECT 'runtime can write bookings',
  has_table_privilege('agendoxa_runtime', 'bookings', 'INSERT')::text
UNION ALL SELECT 'runtime cannot create in public',
  (NOT has_schema_privilege('agendoxa_runtime', 'public', 'CREATE'))::text;
SQL
  log "rehearsal restore finished in $(( $(date +%s) - started ))s (scratch dropped on exit)"
  exit 0
fi
staging_db="${db}_restore_${stamp,,}"
previous_db="${db}_before_restore_${stamp,,}"

log "stopping application containers"
compose --profile app stop api web

log "restoring into $staging_db"
psql_maintenance <<SQL
CREATE DATABASE "$staging_db" TEMPLATE template0 OWNER agendoxa_bootstrap;
SQL
docker exec -i "$AGENDOXA_PG_CONTAINER" sh -c \
  "exec pg_restore -U \"\$POSTGRES_USER\" -d '$staging_db' --exit-on-error --no-password" \
  <"$backup/database.dump"

log "swapping databases (previous kept as $previous_db)"
psql_maintenance >/dev/null <<SQL
ALTER DATABASE "$db" WITH ALLOW_CONNECTIONS false;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$db';
ALTER DATABASE "$db" RENAME TO "$previous_db";
ALTER DATABASE "$staging_db" RENAME TO "$db";
ALTER DATABASE "$previous_db" WITH ALLOW_CONNECTIONS true;
SQL
# Database-level ACLs are not part of pg_dump: reapply them.
apply_roles
log "restore complete; start the matching release with deploy.sh <sha> --skip-migrations"
