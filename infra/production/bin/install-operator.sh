#!/usr/bin/env bash
# Install the operator console launcher and map one named operator account.
#
#   sudo infra/production/bin/install-operator.sh <posix-account> <operator-id> <ssh-public-key-file>
#
# Creates the unprivileged account when missing (no password, no groups, no
# docker access), authorizes its SSH key, maps it in the root-owned
# /etc/agendoxa/operators.json and allows it to run exactly the launcher
# through sudo. See docs/references/operator-console-runbook.md.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

account="${1:?usage: install-operator.sh <posix-account> <operator-id> <ssh-public-key-file>}"
operator_id="${2:?missing operator id}"
key_file="${3:?missing ssh public key file}"
[[ "$account" =~ ^agendoxa-op-[a-z0-9-]{1,20}$ ]] || die "account must match agendoxa-op-<name>"
[[ "$operator_id" =~ ^[A-Za-z0-9._-]{3,64}$ ]] || die "invalid operator id"
[[ -s "$key_file" ]] || die "missing public key"

if ! id "$account" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash --user-group "$account"
  passwd -l "$account" >/dev/null
  log "created account $account"
fi
uid="$(id -u "$account")"
home="$(getent passwd "$account" | cut -d: -f6)"
install -d -m 0700 -o "$account" -g "$account" "$home/.ssh"
install -m 0600 -o "$account" -g "$account" "$key_file" "$home/.ssh/authorized_keys"

install -m 0755 -o root -g root "$(dirname "${BASH_SOURCE[0]}")/operator-console.sh" \
  /usr/local/sbin/agendoxa-operator-console

install -d -m 0755 -o root -g root /etc/agendoxa
map=/etc/agendoxa/operators.json
current='{"operators":[]}'
[[ -s "$map" ]] && current="$(cat "$map")"
jq --arg a "$account" --argjson u "$uid" --arg o "$operator_id" \
  '.operators = ([.operators[] | select(.account != $a and .uid != $u and .operatorId != $o)]
                 + [{account: $a, uid: $u, operatorId: $o}])' <<<"$current" >"$map.tmp"
chown root:root "$map.tmp"
chmod 0644 "$map.tmp"
mv -f "$map.tmp" "$map"

rule="/etc/sudoers.d/agendoxa-operator-${account#agendoxa-op-}"
printf '%s ALL=(root) NOPASSWD: /usr/local/sbin/agendoxa-operator-console ""\n' "$account" >"$rule.tmp"
chmod 0440 "$rule.tmp"
visudo -cf "$rule.tmp" >/dev/null || { rm -f "$rule.tmp"; die "invalid sudoers rule"; }
mv -f "$rule.tmp" "$rule"
log "operator $account (uid $uid) mapped to $operator_id"
