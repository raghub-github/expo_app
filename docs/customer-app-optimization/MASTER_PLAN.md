# Customer App Optimisation Programme — Master Plan

Single source of truth for the customer-application optimisation programme
(phases 00–14). **Read this file, [PROGRESS.md](PROGRESS.md) and
[ISSUE_REGISTER.md](ISSUE_REGISTER.md) at the start of every working session.**

| | |
|---|---|
| Programme baseline commit | `6abc4683` (main, 2026-12-19) |
| Working branch (Phase 00–01) | `fix/customer-phase01-server-authority` |
| Detailed audit | Private, outside git (`/private/audits/customer-app-audit-2026-12-19/`). Security findings are described here only in neutral terms until their fixes are deployed. |
| Owner approvals needed for | business-rule changes, production DB migrations/writes, production deploys, unavoidable breaking API changes, missing credentials, critical test failures, major architectural trade-offs |

## Status vocabulary

Every issue, screen, function, endpoint and table uses exactly one of:
`Not started` · `Under investigation` · `Confirmed` · `Implementation in progress` ·
`Implemented` · `Automated tests passed` · `Device verification pending` ·
`Fully verified` · `Blocked` · `Deferred with justification` · `Not applicable`.

"Fully verified" requires device or production evidence, not only tests.

## Non-negotiable rules (summary)

No direct production data changes; no unapproved production migrations or deploys;
no real payments or live orders in testing; no exposed credentials or customer data;
no silent feature removal; no business-rule change without documented approval; no
breaking the merchant, rider or admin apps; no unnecessary complexity; no fabricated
measurements; no destructive Git operations; no "fixed" claim without verification;
correctness over speed for money; never trust client-provided money or routing values.

## Phases

| Phase | Scope | Status |
|---|---|---|
| 00 | Repository verification, tracking docs, inventory, baseline capture plan | Implemented (device baselines: Device verification pending) |
| 01 | Critical server-authority and safety fixes (checkout adjustments, ride/parcel distance, single placement path, write retries, public quote limits, token storage, logs) | Automated tests passed — device verification pending; one item blocked on a decision (see UNRESOLVED_ISSUES) |
| 02 | Network: response compression, startup request cleanup, image sizing | Not started |
| 03 | Menu/listing N+1 queries, polling consolidation | Not started |
| 04 | Root layout, navigation, state management, list virtualisation | Not started |
| 05 | Modular structure, backend layering, async work, caching, DB access | Not started |
| 06 | Auth/OTP flow, startup dependency graph, unified discovery service | Not started |
| 07 | Home loading, location, search | Not started |
| 08 | Menu, cart, offers; billing engine with golden bills | Not started |
| 09 | Checkout state machine, payments | Not started |
| 10 | Ride/parcel/map; order-status push events; active orders and cursor pagination | Not started |
| 11 | Realtime fan-out; remaining screens | Not started |
| 12 | DSA and PostgreSQL work, migrations, scalability | Not started |
| 13 | Testing (unit, integration, E2E, failure, device) | Not started |
| 14 | Release (R8), observability, deployment plan | Not started |

## Continuity protocol

1. Read MASTER_PLAN → PROGRESS → ISSUE_REGISTER.
2. `git status` / `git log -5`; confirm the working branch; never reset to the audit commit.
3. Continue from PROGRESS "Next steps". Update PROGRESS and the affected coverage files as work lands.
4. At the end of a phase, write `reports/PHASE_NN.md` (summary, technical comparison table
   with "Not measured" where applicable, testing report, risk report, completion decision).

## Inventory (at `6abc4683` + Phase 01 working tree, 2026-12-19)

| Item | Count / version |
|---|---|
| Customer app screens (`app/**/*.tsx`, excluding `_layout`) | 86 (+13 layouts) |
| Customer app TS/TSX source files (excluding native dirs) | 1,044 |
| Customer app tests in `npm test` | 53 files |
| Backend route modules (`*.routes.ts`) | 78 |
| Backend test files | 214 |
| Latest numbered migration | `0657_tighten_client_rls_policies` (no migration in Phase 01) |
| Expo SDK / React Native / React | ~54.0.33 / 0.81.5 / 19.1.0 |
| expo-router / React Query / zustand / FlashList | ~6.0.23 / ^5.90.12 / ^5.0.9 / 2.0.2 |
| Backend Fastify / Zod / drizzle-orm / postgres.js | ^5.4.0 / ^4.1.5 / ^0.45.1 / ^3.4.7 |
| TypeScript | ~5.9.2 (app and backend) |
| Node (local) | 24.5.0 |
| App version (`app.json`) | 1.0.1 (no app-version header is sent to the backend) |

Route and endpoint appendices for the audit commit live with the private audit.

## Commands

| Purpose | Command (run from the uppercase `C:/Users/HP/expo_app/...` path) |
|---|---|
| Backend typecheck | `cd backend && node ../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` |
| Backend tests | `cd backend && npm test` |
| One backend test file | `node --import tsx/esm --experimental-test-module-mocks --test <file>` |
| App typecheck | `cd apps/customer_app && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` |
| App tests | `cd apps/customer_app && npm test` |
| App bundle check (before any EAS build) | `cd apps/customer_app && npx expo export --platform android --output-dir <tmp>` |

Environments: no staging environment was identified. Production is the only shared
environment, so all verification here is local (unit, route-level and PGlite tests);
device checks need an EAS build installed by the owner.
