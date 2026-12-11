#!/usr/bin/env bash
# Print the effective-privilege report and fail unless every check passes.
#
#   sudo infra/production/bin/verify-privileges.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
require_root

report="$(psql_bootstrap <"$SQL_DIR/90-verify-privileges.sql")"
printf '%s\n' "$report"
grep -q 'ALL PRIVILEGE CHECKS PASSED' <<<"$report" || die "privilege checks failed"
