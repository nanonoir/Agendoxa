#!/usr/bin/env bash
# Operator console launcher (IAM-01 console in the running release image).
#
# Installed root-owned as /usr/local/sbin/agendoxa-operator-console and
# invoked by a named, unprivileged operator account through a sudoers rule
# that allows exactly this path and no arguments:
#
#   agendoxa-op-<name> ALL=(root) NOPASSWD: /usr/local/sbin/agendoxa-operator-console ""
#
#   ssh -t agendoxa-op-<name>@host sudo /usr/local/sbin/agendoxa-operator-console
#
# The operator never reads the console credential: root passes console.env to
# Docker. Inside the container the process runs with the operator's own
# UID/GID and the host passwd database, so the console verifies the real named
# account against the root-owned /etc/agendoxa/operators.json, as documented
# in docs/references/operator-console-runbook.md.
set -Eeuo pipefail
umask 077
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

(($# == 0)) || { echo "This launcher takes no arguments." >&2; exit 2; }
[[ "$(id -u)" -eq 0 ]] || { echo "Run through sudo." >&2; exit 1; }
uid="${SUDO_UID:-}"
gid="${SUDO_GID:-}"
[[ "$uid" =~ ^[1-9][0-9]*$ && "$gid" =~ ^[1-9][0-9]*$ ]] || { echo "Operator account required." >&2; exit 1; }
[[ -t 0 && -t 1 ]] || { echo "A local interactive terminal is required." >&2; exit 1; }

config=/etc/onflowlabs/apps/agendoxa
state=/srv/onflowlabs/apps/agendoxa/state
operators=/etc/agendoxa/operators.json
release="$(cat "$state/current-release")"
[[ "$release" =~ ^[0-9a-f]{40}$ ]] || { echo "No current release." >&2; exit 1; }

exec docker run --rm -it \
  --network agendoxa_database \
  --env-file "$config/console.env" \
  -e NODE_ENV=production \
  -e AGENDOXA_OPERATORS_FILE="$operators" \
  --user "$uid:$gid" \
  --read-only --tmpfs /tmp:size=16m \
  --cap-drop ALL --security-opt no-new-privileges:true \
  -v /etc/passwd:/etc/passwd:ro \
  -v /etc/group:/etc/group:ro \
  -v "$operators:$operators:ro" \
  --log-driver none --no-healthcheck \
  "agendoxa-api:$release" \
  node dist/modules/identity/adapters/in/cli/operator.cli.js
