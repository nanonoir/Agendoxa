#!/usr/bin/env bash
# Resource and exposure snapshot for the host (OPS-03 partial scope).
#
#   sudo infra/production/bin/measure.sh
#
# Prints per-container memory/CPU, host memory, disk, Agendoxa volume and
# backup sizes, published ports and health of every container on the host,
# so the impact on the other projects can be compared before/after a release.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

echo "== $(date -u +%Y-%m-%dT%H:%M:%SZ) $(hostname)"
echo "== containers (all projects)"
docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.CPUPerc}}'
echo "== health"
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
echo "== host memory"
free -m
echo "== load"
uptime
echo "== disk"
df -h / | tail -n 1
echo "== agendoxa volumes"
docker system df -v 2>/dev/null | awk '/^VOLUME NAME/ {p=1} p && /agendoxa/'
echo "== agendoxa images"
docker image ls --format '{{.Repository}}:{{.Tag}}\t{{.Size}}' | grep '^agendoxa-' || true
echo "== backups"
du -sh "$AGENDOXA_BACKUP_DIR" 2>/dev/null || true
echo "== listening sockets bound beyond loopback"
ss -tlnH | awk '{print $4}' | grep -vE '^(127\.|\[::1\]|\[::ffff:127\.)' || true
