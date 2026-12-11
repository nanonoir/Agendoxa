#!/usr/bin/env bash
# Protected pre-migration backup (OPS-02, decision D7A).
#
#   sudo infra/production/bin/backup-db.sh <label>
#
# Writes <backups>/<UTC timestamp>-<label>/ with:
#   database.dump   pg_dump custom format of the application database
#                   (business data, pgboss and agent_checkpoints schemas)
#   roles.sql       role definitions without passwords (pg_dumpall --roles-only)
#   SHA256SUMS      integrity check, verified before any restore
# Directory 0700 and files 0600, root-only. Prints the backup directory.
# Off-host, encrypted and periodic backups are OPS-03 follow-up work.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

label="${1:?usage: backup-db.sh <label>}"
[[ "$label" =~ ^[A-Za-z0-9._-]{1,80}$ ]] || die "invalid label"

install -d -m 0700 -o root -g root "$AGENDOXA_BACKUP_DIR"
target="$AGENDOXA_BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ)-$label"
install -d -m 0700 -o root -g root "$target"

docker exec "$AGENDOXA_PG_CONTAINER" sh -c \
  'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --compress=6 --no-password' \
  >"$target/database.dump"
docker exec "$AGENDOXA_PG_CONTAINER" sh -c \
  'exec pg_dumpall -U "$POSTGRES_USER" --roles-only --no-role-passwords' \
  >"$target/roles.sql"

# A dump that pg_restore cannot list is not a backup.
docker exec -i "$AGENDOXA_PG_CONTAINER" pg_restore --list >/dev/null <"$target/database.dump" \
  || die "backup verification failed: $target"

(cd "$target" && sha256sum database.dump roles.sql >SHA256SUMS)
chmod 0600 "$target"/*
log "backup written ($(du -sh "$target" | cut -f1))"
printf '%s\n' "$target"
