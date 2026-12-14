#!/usr/bin/env bash
# Schedule the daily local backup (functional pilot SPEC-05, D13/D17).
#
#   sudo infra/production/bin/install-backup-timer.sh
#
# Runs backup-daily.sh once a day (03:30 server time, persistent across
# downtime). Failures show in `systemctl status agendoxa-backup.service` and
# the journal; successes append to <state>/backups.log.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

script="$AGENDOXA_REPO_DIR/infra/production/bin/backup-daily.sh"
[[ -x "$script" ]] || die "$script is missing or not executable"

cat >/etc/systemd/system/agendoxa-backup.service <<UNIT
[Unit]
Description=Agendoxa daily local PostgreSQL backup (7-day retention)
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
Environment=AGENDOXA_APP_ROOT=${AGENDOXA_APP_ROOT}
Environment=AGENDOXA_CONFIG_DIR=${AGENDOXA_CONFIG_DIR}
ExecStart=${script}
UNIT

cat >/etc/systemd/system/agendoxa-backup.timer <<UNIT
[Unit]
Description=Run the Agendoxa daily backup

[Timer]
OnCalendar=*-*-* 03:30:00
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now agendoxa-backup.timer
systemctl --no-pager list-timers agendoxa-backup.timer || true
