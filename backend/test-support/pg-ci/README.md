# Real-PostgreSQL CI schema

`schema.sql` is the schema that the real-PostgreSQL CI tests run on. CI loads it
into an empty PostgreSQL 17.6 container, then applies the migrations in
`baseline-migrations.txt` (already in production), runs the tests, applies
`pending-migrations.txt` (not yet in production) with rollback checks, and runs
the tests again.

## Frozen baseline

`schema.sql` is frozen. It is never regenerated; CI fails if it changes
(`schema.sql.sha256`). New tables, columns, functions and constraints reach CI
only as version-controlled migrations: `backend/drizzle/`, or an existing
`dashboard/drizzle/` migration that already ran in production. No schema
derived from production's catalog is written into the repository.

Why a baseline at all: the repository's migrations cannot build a database from
an empty one. Several core tables (orders, payments, merchant and wallet tables)
were created outside the five migration folders, the folders are independent
sequences with no shared order, and most of these tables have no definition in
`backend/src/db/schema.ts` (62 of the 92 tables here). Rebuilding them from
fragments would mean guessing column types, defaults and constraints, which
would make the money tests weaker than production, not stronger.

What it contains: definitions of 92 tables (columns, constraints, indexes,
partitions, sequences, triggers) and the trigger functions they need, plus enum
and domain types. What it does not contain: any data, grants, row-level
security, policies, comments, owners, roles, or connection details. It was
reviewed for credentials, keys, tokens, URLs, e-mail addresses and IP addresses
(none present) before being frozen.

## Adding schema a test needs

1. Write a migration in `backend/drizzle/` (with its `_rollback.sql`).
2. Not yet in production: add it to `pending-migrations.txt`.
3. Already in production: add it to `baseline-migrations.txt`. This also covers
   a production function the baseline does not contain (it holds tables and
   their trigger functions only): add the migration that defines it, after
   checking that its definition matches production's.

List entries: a bare name (`0246_x.sql`) is `backend/drizzle/0246_x.sql`; a
dashboard migration is written out (`dashboard/drizzle/0160_x.sql`). No other
folder is accepted. `migration-list.mjs` resolves a list and stops the job,
naming the entry, when a file is missing, listed twice or in another folder
(`migration-list.test.mjs` runs first in pg-integration). `apply-baseline.sh`
applies `baseline-migrations.txt` for `pg-integration.yml`,
`backend-full-suite.yml` and the e2e stack (`backend/test-support/e2e/stack.sh`),
so all three build the same schema.

A table whose production shape no version-controlled migration can build here
is left out rather than built partially. Today that is `billing_discounts`
(created by dashboard 0160, but the `coupon_config` column and
`billing_discount_usages` that the code reads come from 0486/0496, which need
dashboard 0170's `geo_pricing_level`): `apply-baseline.sh` drops it right
after the baseline list. The e2e stack then gets it from its `schema.ts` gap
fill, as before.

`scripts/ci-db/build-pg-fixture.mjs` still exists for private comparison
against a local copy; by default it writes to a temporary file, never to this
folder.
