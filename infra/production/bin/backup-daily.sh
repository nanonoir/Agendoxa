#!/usr/bin/env bash
# Daily local backup with seven-day retention (functional pilot SPEC-05, D13/D17).
#
#   sudo infra/production/bin/backup-daily.sh
#
# Run by agendoxa-backup.timer (install-backup-timer.sh). Writes one
# <UTC timestamp>-daily backup through backup-db.sh, then deletes only `*-daily`
# directories older than AGENDOXA_BACKUP_RETENTION_DAYS (default 7). Pre-deploy
# backups (`*-pre-<sha>`) are rollback points and are never pruned here.
# A backup on the same host does not survive the loss of the host.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

retention="${AGENDOXA_BACKUP_RETENTION_DAYS:-7}"
[[ "$retention" =~ ^[1-9][0-9]?$ ]] || die "invalid AGENDOXA_BACKUP_RETENTION_DAYS"

target="$("$(dirname "${BASH_SOURCE[0]}")/backup-db.sh" daily)"

# The backup is private: refuse to keep running with looser permissions.
[[ "$(stat -c '%a %U' "$AGENDOXA_BACKUP_DIR")" == "700 root" ]] \
  || die "$AGENDOXA_BACKUP_DIR must be root:root 0700"
[[ "$(stat -c '%a %U' "$target")" == "700 root" ]] || die "$target must be root:root 0700"
(cd "$target" && sha256sum --quiet --check SHA256SUMS) || die "integrity check failed: $target"

pruned=0
while IFS= read -r -d '' old; do
  rm -rf -- "$old"
  pruned=$((pruned + 1))
done < <(find "$AGENDOXA_BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '*-daily' \
  -mtime "+$((retention - 1))" -print0)

log "daily backup $target verified; pruned $pruned older than $retention days"
printf '%s ok target=%s pruned=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$target" "$pruned" \
  >>"$AGENDOXA_STATE_DIR/backups.log"
