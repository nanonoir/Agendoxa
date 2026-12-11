#!/usr/bin/env bash
# Schedule the bounded HTTP idempotency purge (TD-09) with a systemd timer.
#
#   sudo infra/production/bin/install-maintenance-timer.sh
#
# Every 15 minutes, runs `idempotency:purge` from the current release image
# with the column-scoped agendoxa_maintenance credential (maintenance.env).
# Output is counts only; failures show in `systemctl status` and the journal.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

cat >/etc/systemd/system/agendoxa-idempotency-purge.service <<UNIT
[Unit]
Description=Agendoxa HTTP idempotency purge (TD-09)
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
ExecStart=/bin/sh -c 'exec docker run --rm --network ${AGENDOXA_DB_NETWORK} --read-only --cap-drop ALL --security-opt no-new-privileges:true --no-healthcheck --env-file ${AGENDOXA_CONFIG_DIR}/maintenance.env -e NODE_ENV=production "agendoxa-api:\$(cat ${AGENDOXA_STATE_DIR}/current-release)" node dist/platform/http/idempotency/purge-expired-idempotency.cli.js'
UNIT

cat >/etc/systemd/system/agendoxa-idempotency-purge.timer <<UNIT
[Unit]
Description=Run the Agendoxa idempotency purge every 15 minutes

[Timer]
OnBootSec=5min
OnUnitActiveSec=15min
RandomizedDelaySec=60
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now agendoxa-idempotency-purge.timer
systemctl start agendoxa-idempotency-purge.service
systemctl --no-pager --lines=3 status agendoxa-idempotency-purge.service || true
