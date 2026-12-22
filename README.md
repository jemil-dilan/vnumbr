# VNumber

VNumber is one platform with two products:

| Product | Provider | What the customer buys |
|---|---|---|
| **VNumber Instant** | PVACodes | A temporary number to receive a one-time SMS/OTP code. No code, no charge. |
| **VNumber Rent** | DIDWW | A rented mobile/DID number, billed monthly, with SMS inbound where the provider confirms it. |

Both products share one account, wallet, order history, invoices, notifications, support, and admin console.

---

## Project status

> **Foundation and payments complete (M0–M2).** Sprint **M3** (dual catalog and pricing) is in progress; M3-01 through M3-04 are complete. This checkout still does **not** deliver a sellable checkout: orders, payment-at-checkout and fulfilment arrive in M4–M5.

The planning, governance, schema v2, design system, mock provider layer, CI gate, multi-currency wallet, payment adapters, provider catalog sync, server-side pricing and the public Instant catalogue are complete.

| Area | Real state in this checkout |
|---|---|
| API (`apps/api`) | NestJS + Prisma/PostgreSQL. Modules: auth, admin, customer, wallet, payments, catalog, pricing, health. |
| Web (`apps/web`) | Next.js app with public, auth, account and admin screens. |
| Wallet, orders, payments | Wallet ledger and top-up payments are implemented; orders/checkout are **not** yet. |
| Instant fulfilment (PVACodes) | Catalog sync and pricing are implemented; fulfilment (OTP) arrives in M5. |
| Rental fulfilment (DIDWW) | Catalog sync and pricing are implemented; provisioning arrives in M5. |
| CI | GitHub Actions with PostgreSQL, migrations, typecheck, lint, tests, build and secret scan. |
| Catalog and pricing | Instant/Rent catalog sync in M3-01/M3-02; server-only `PriceRule` + manual `FxRate` quotes in M3-03; public Instant catalogue and review screen in M3-04. |
| Legacy `backend/` / `frontend/` | **Removed in M1-01.** Reusable CinetPay logic lives in `apps/api/src/integrations/payments/`. |
| Legacy SQLite / Nginx path | **Removed in M1-01.** |
| `apps/mobile` | Expo app; out of scope until after MVP. |

Do not treat any screen or route in this repository as a working purchase flow.

---

## Documentation

Read in this order:

1. [`AGENTS.md`](AGENTS.md) — engineering protocol, definition of done, commit rules.
2. [`docs/MVP_PLAN.md`](docs/MVP_PLAN.md) — the authoritative MVP execution plan (M0–M6, 55 tasks).
3. [`docs/M1_EXIT_REVIEW.md`](docs/M1_EXIT_REVIEW.md) — M1 evidence, carried risks and the M2 start decision.
4. [`docs/COMPLETE_IMPLEMENTATION_PLAN.md`](docs/COMPLETE_IMPLEMENTATION_PLAN.md) — post-MVP roadmap; reference only, do not execute first.
5. [`docs/PROVIDER_NOTES.md`](docs/PROVIDER_NOTES.md) — verified PVACodes and DIDWW contracts.
6. [`docs/DECISIONS.md`](docs/DECISIONS.md) — product and architecture decisions.
7. [`docs/MANUAL_TEST_PLAN.md`](docs/MANUAL_TEST_PLAN.md) — full manual test plan (18 suites, mock-mode recipes, known defects).

---

## Repository layout

```
apps/api/          NestJS API + Prisma schema and migrations
apps/web/          Next.js web app
apps/mobile/       Expo mobile app (post-MVP)
docs/              MVP plan, complete plan, decisions, provider notes
docs/archive/      Superseded documents, kept for history
scripts/           One-off tooling (provider spike in M0-04)
```

---

## Prerequisites

- Node.js 24 and npm
- PostgreSQL 17 (local or via `docker compose up -d postgres`)
- No provider credentials are needed for mock mode

---

## Local development

```bash
npm ci
cp .env.example .env        # set DATABASE_URL; never commit .env
docker compose up -d postgres
npm --workspace @vnumber/api run prisma:generate
npm --workspace @vnumber/api run prisma:migrate:deploy
npm run dev:api             # API on http://localhost:3000/api/v1
npm run dev:web             # Web on http://localhost:3003
```

`prisma generate` works without a running database. Database commands need a reachable `DATABASE_URL`.

`WEB_ORIGIN` must match the exact origin the browser uses. `npm run dev:web` pins
the dev server to port 3003 (`apps/web/package.json`) so it never silently drifts to
another port when one is taken; keep `.env` in sync if you change it. Until the two
match, every request fails in the browser as a CORS error at
`apps/web/src/lib/api.ts`, and the API boot log names the origin it accepts.

### Verification

```bash
npm run verify
```

This runs, in order:

1. `check:secrets` (tracked and unignored files; prints file/line only)
2. `prisma generate` (via `pretypecheck`)
3. `typecheck` for every workspace
4. `lint` (ESLint + typescript-eslint)
5. API tests (needs a migrated PostgreSQL database)
6. Production build for API and web

Tests start the real Nest application, so they need a reachable database. Create one and apply migrations first:

```bash
docker compose up -d postgres
npm --workspace @vnumber/api run prisma:migrate:deploy
npm run verify
```

`.env.test.example` documents the test variables. Use a dedicated test database, never production.

### CI

`.github/workflows/ci.yml` runs on every pull request and on `main` with a PostgreSQL 17 service. It performs the secret scan, install, Prisma generation, migrations, typecheck, lint, tests and the API/web build. A failing step blocks the run; protect `main` with a required “Verify” status check so a red build cannot be merged.

CI uses test-only encryption keys and `INTEGRATION_MODE=mock`; no provider credential is required.

---

## Security rules

- Provider keys and payment keys are server-side only. Never in Git, the browser, logs, or the admin UI.
- PVACodes passes its key in the query string: redact `key=...` in every log and error.
- DIDWW access tokens are cached in memory only, never in the database.
- OTP codes and customer documents are encrypted at rest.
- `.env` is never committed. Only `.env.example` is tracked.

If a secret is exposed: stop, rotate it, and record an incident note.

---

## Current limitations

- Wallet and top-up exist, but there is no checkout or order lifecycle yet.
- No Instant OTP fulfilment and no rental provisioning.
- The Instant catalogue is browsable and its review screen is live, but no order is created; the rental catalogue screen arrives in M3-05.
- No invoice, notification, or support flow beyond existing scaffolding.
- Admin catalog/pricing/FX editing arrives in M3-06.

These are tracked as tasks in `docs/MVP_PLAN.md`, not as accepted product behaviour.
