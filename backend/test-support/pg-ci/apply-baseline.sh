#!/usr/bin/env bash
# Applies baseline-migrations.txt to a CI database that already holds
# scripts/dev-db/bootstrap.sql + the frozen schema.sql + scripts/dev-db/post-load.sql,
# then removes what the CI schema leaves out on purpose (README.md). One place for
# pg-integration.yml, backend-full-suite.yml and backend/test-support/e2e/stack.sh.
#
#   PG_CONTAINER=<container id> [PG_DB=gatimitra] bash backend/test-support/pg-ci/apply-baseline.sh
#
# migration-list.mjs resolves the list: a bare name is backend/drizzle/<name>, a
# dashboard/drizzle/<name> entry is written out. A missing, duplicate or
# out-of-folder entry stops here, with an ::error:: line naming it.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
: "${PG_CONTAINER:?PG_CONTAINER is required}"
db="${PG_DB:-gatimitra}"
psql_run() { docker exec -i "$PG_CONTAINER" psql -U gatimitra -d "$db" -v ON_ERROR_STOP=1 -q -o /dev/null "$@"; }

list="$(cd "$REPO" && node backend/test-support/pg-ci/migration-list.mjs backend/test-support/pg-ci/baseline-migrations.txt)"
for m in $list; do
  echo "baseline migration $m"
  psql_run < "$REPO/$m"
done

# Left out (owner question CI-B1b; see baseline-migrations.txt): dashboard 0160
# creates billing_discounts, but the coupon_config column and billing_discount_usages
# that the code reads come only from 0486/0496, which need dashboard 0170's
# geo_pricing_level type. 0667's trigger on coupon_config fails on the partial table.
# No CASCADE: nothing else may depend on it.
echo "left out: billing_discounts"
psql_run -c "DROP TABLE public.billing_discounts"
