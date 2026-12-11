#!/usr/bin/env bash
# Basic recovery: restore the application database from a backup directory
# written by backup-db.sh (OPS-02/OPS-03 partial scope).
#
#   sudo infra/production/bin/restore-db.sh <backup-dir> --confirm
#
# Stops the application containers, restores into a fresh database created
# from template0 under a temporary name, swaps names only after a successful
# restore, and keeps the previous database renamed as
# <db>_before_restore_<timestamp> for manual inspection (never dropped here).
# Roles are not recreated: the target cluster must already have them
# (01-roles.sql). Start the release that matches the restored schema afterwards.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

backup="${1:?usage: restore-db.sh <backup-dir> --confirm}"
[[ "${2:-}" == "--confirm" ]] || die "refusing to restore without --confirm"
[[ -f "$backup/database.dump" && -f "$backup/SHA256SUMS" ]] || die "not a backup directory"
(cd "$backup" && sha256sum --quiet --check SHA256SUMS) || die "backup integrity check failed"

db="$AGENDOXA_DB_NAME"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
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
