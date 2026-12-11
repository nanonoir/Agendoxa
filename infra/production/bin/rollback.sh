#!/usr/bin/env bash
# Roll back to a previous release (OPS-02).
#
#   sudo infra/production/bin/rollback.sh <previous-sha>                        # code only
#   sudo infra/production/bin/rollback.sh <previous-sha> --restore <backup-dir> # code + data
#
# Code-only rollback is valid when the current schema is backward compatible
# with <previous-sha> (additive migrations). When the failed release applied a
# migration the previous code cannot run against, restore the pre-migration
# backup taken by deploy.sh: data written after that backup is lost, so take a
# fresh backup first (backup-db.sh) and record the decision.
#
# The repository checkout must already be at <previous-sha> and its images
# must still be loaded (deploy.sh never deletes images).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

sha="${1:-}"
require_sha "$sha"
here="$(dirname "${BASH_SOURCE[0]}")"

if [[ "${2:-}" == "--restore" ]]; then
  backup="${3:?missing backup directory}"
  "$here/backup-db.sh" "before-rollback-${sha:0:12}" >/dev/null
  "$here/restore-db.sh" "$backup" --confirm
fi

"$here/deploy.sh" "$sha" --skip-migrations
