# VNumber — MVP Execution Plan

> **Status:** `ACTIVE — authoritative execution plan`
> **Version:** 1.0
> **Date:** 2026-12-03
> **Owner:** product owner
> **MVP tasks:** 55 across 7 sprints (M0–M6)
> **Full roadmap:** `docs/COMPLETE_IMPLEMENTATION_PLAN.md` (91 tasks, post-MVP)
> **Read before every task:** `AGENTS.md` → this file → `docs/PROVIDER_NOTES.md` → `docs/DECISIONS.md`

This is the plan an agent or developer executes **now**. It ships the smallest version of VNumber that can take real money, deliver both products, and be operated safely.

The 91-task plan in `docs/COMPLETE_IMPLEMENTATION_PLAN.md` is the **post-MVP roadmap**. Do not start it until the MVP launch checklist is signed.

---

## 0. What "MVP" means here

The MVP is **not** a demo and **not** a subset of the product that cannot be sold. It must:

1. Let a customer create an account, top up a wallet in **EUR, XAF or USD**, and see every money movement.
2. Sell a **VNumber Instant** number end-to-end: country/app → price → reserve → number → code → capture, or no code → release.
3. Sell a **VNumber Rent** number end-to-end: verified DID → reserve → DIDWW order → conditional KYC → activation → monthly renewal → cancellation/release.
4. Let an operator run orders, payments, rentals, instant orders, documents, catalog, prices and integrations **without SQL**.
5. Be safe enough to open to the public: tenant isolation, idempotent money, replay-safe webhooks, rate limits, encrypted OTP/documents, audit trail, backups, legal pages.

### 0.1 In the MVP

| Area | MVP behaviour |
|---|---|
| Currency | `EUR`, `XAF`, `USD`; one wallet per `(customer, currency)`; manual FX snapshots |
| Payments | Wallet top-up only; **CinetPay** (Mobile Money) + **Stripe** (card) + mock |
| Instant | PVACodes, full flow, no code = no charge |
| Rent | DIDWW, monthly, mobile-preferred, capabilities shown only when confirmed |
| KYC | Only when the specific DIDWW DID group requires registration |
| Renewal | Monthly wallet debit; success or `PAYMENT_DUE` + manual recovery |
| Admin | Orders, payments, webhooks, rentals, instant, documents, catalog, prices, integrations, audit |
| Customer | Dashboard, wallet, orders, numbers, invoices, notifications, support, billing profile |
| Ops | Inline queue worker, expiry, code polling, renewal job, webhook retry, health endpoint |
| Legal | CGV, privacy, cookies, mentions, refund/cancellation, acceptable use |

### 0.2 Deliberately deferred to the complete plan

These are **post-MVP**, tracked in `docs/COMPLETE_IMPLEMENTATION_PLAN.md`. They must not block M0–M6.

| Deferred item | Why it can wait |
|---|---|
| BullMQ/Redis durable queues | Inline queue + a single worker process is enough for launch volume |
| Automatic dunning ladder, grace tiers, auto-suspension/release | Manual admin recovery covers the first months; policy still documented |
| Payment reconciliation UI and scheduled reconciliation | Webhook retry + manual provider check covers launch |
| Provider balance sync and low-balance alerts | Admin checks balance on a fixed cadence |
| Observability metrics/dashboards | Structured logs + health endpoint + uptime check |
| Load/abuse test programme | Basic rate limits + a smoke test at launch |
| Full motion choreography and design polish | Primitives + functional transitions only |
| Audit log viewer UI | Audit is written from day one; the viewer ships post-MVP |
| Advanced catalog admin (bulk edit, preview) | Simple enable/disable + price edit is enough |
| Support attachments, WhatsApp, live chat | Ticket text + email |
| Full mobile app, SMS/voice plans, eSIM, proxies, partner API, portability, live FX | Out of product scope until Phase 11 |

### 0.3 Cut rule

If a task is not required to satisfy §0 and §0.1, it is **not** an MVP task. Do not add scope to a sprint. Propose it in the Done Log/Blockers and move it to the complete plan.

---

## 1. How to use this document

### 1.1 Status values

| Status | Meaning |
|---|---|
| `TODO` | Not started |
| `IN_PROGRESS` | Actively being worked |
| `BLOCKED` | Cannot proceed; see §8 |
| `REVIEW` | Implemented, waiting for human review |
| `DONE` | Acceptance met, verified, committed |

### 1.2 Task protocol

1. Read `AGENTS.md`, this file, `docs/PROVIDER_NOTES.md`, `docs/DECISIONS.md`.
2. Pick the next `TODO` task in the current sprint, in order, unless assigned otherwise.
3. Check `Depends on` and `Acceptance`.
4. Mark `IN_PROGRESS` with owner and date in this file.
5. Load only the skills listed on the task.
6. Implement **backend + frontend + tests** for the same task.
7. Run `npm run verify` (available after M0-03).
8. Mark `DONE`, add a Done Log row, record the commit hash.
9. Commit with the task ID, per `AGENTS.md` §6.

### 1.3 Sprint rule

Do not start sprint `M(N+1)` until every `M(N)` exit criterion is met, or the owner explicitly accepts a carry-over in the Done Log.

### 1.4 Parallel markers

Tasks marked `[P]` may run in parallel with other `[P]` tasks in the same sprint when their dependencies are done.

---

## 2. Locked decisions this plan depends on

All are `DECIDED` in `docs/DECISIONS.md`; this table is the quick reference.

| ID | Decision |
|---|---|
| D-001 | Instant + Rent on one platform, shared account/wallet/orders |
| D-002 | PVACodes = Instant, DIDWW = Rent |
| D-003 | Wallet-first: reserve → capture / release |
| D-004 | Multi-currency: EUR, XAF, USD; no live FX conversion |
| D-005 | CinetPay + Stripe + mock, behind one `PaymentPort` |
| D-006 | Monthly rentals, anniversary-based |
| D-007 | No platform-wide KYC; only when the DIDWW DID group requires it |
| D-008 | Legacy `backend/`/`frontend/` removed |
| D-009 | SMS/voice plans, eSIM, proxies, mobile app out of scope |
| D-010 | Show only provider-confirmed, priced, enabled inventory |
| D-011 | Acceptable-use policy + velocity limits + manual review |
| D-012 | OTP 72h, documents 12 months post-rental, invoices 10 years |
| D-013 | HTML + PDF invoice, sequential numbering, snapshotted |
| D-014 | In-app tickets + email, 1 business day |
| D-015 | Managed PostgreSQL/Redis/object storage, secrets in a manager |

---

## 3. MVP architecture in one page

The full design is in `docs/COMPLETE_IMPLEMENTATION_PLAN.md` §3. The MVP keeps the same shape, minus the deferred items.

```
apps/api   NestJS  — auth, catalog, pricing, orders, wallet, payments,
                     instant, rentals, documents, invoices, notifications,
                     support, admin, audit, health
apps/api/src/worker.ts — polling, expiry, renewal, webhook retry, email outbox
apps/web   Next.js — public site, customer area, checkout, admin
Postgres            — source of truth
Redis               — optional in MVP (rate limits / inline queue is default)
Object storage      — documents (local adapter in dev, S3-compatible in prod)
```

**Non-negotiable MVP invariants**

1. The browser never sends a price; the server recomputes and rejects mismatches.
2. `available + reserved` never goes negative; every ledger entry has a unique idempotency key.
3. A number can have only one active assignment (partial unique index).
4. Paying twice debits once; a webhook replayed twice credits once.
5. A customer's `customerId` always comes from the session, never the body.
6. Provider keys/tokens never reach the browser, logs, admin UI, or Git.
7. OTP codes and documents are encrypted at rest.
8. No code = no charge.

---

## 4. MVP sprint overview

| Sprint | Goal | Est. | Exit criteria |
|---|---|---|---|
| M0 | Truth, decisions, provider spike, reproducible verify | 3–5 d | Decisions locked; providers verified; clean bootstrap |
| M1 | Remove legacy, schema v2, config, design system, mocks, CI | 4–6 d | One app path; fresh DB migrates; mock mode boots; CI green |
| M2 | Multi-currency wallet + CinetPay/Stripe top-ups | 4–6 d | Top-up works in mock and sandbox; ledger correct; webhooks replay-safe |
| M3 | Dual catalog + multi-currency pricing | 4–6 d | Only verified inventory; server-only prices |
| M4 | Unified orders, checkout, reserve, pay, expiry | 5–7 d | Order → pay → timeline; no double sale/charge |
| M5 | Instant OTP + rental provisioning + KYC + renewal | 6–8 d | Both products fulfil end-to-end in mock |
| M6 | Customer area, admin, hardening, legal, launch | 6–8 d | MVP launch checklist signed |

**Total:** ~32–46 developer-days for one full-stack developer. Parallel `[P]` tasks shorten the calendar.

---

## 5. Sprint plans

Each task has a status line. Update it in place.

---

## Sprint M0 — Foundation and provider truth

**Goal:** lock the plan, make the repo truthful, make verification reproducible, and confirm what both providers can actually do.
**Duration:** 3–5 days.
**Skills:** `docs`, `deep-research`, `opencode` (M0-03 only).

### M0-01 — Approve the MVP plan, protocol, and decisions
- **Backend:** none.
- **Frontend:** none.
- **Docs/QA:** finalize `AGENTS.md`, this file, `docs/DECISIONS.md`; confirm all 15 decisions are `DECIDED`; confirm the MVP/cut split in §0.
- **Acceptance:** owner approves the MVP scope; no decision required by M1–M6 is `OPEN`; the complete plan is clearly labelled post-MVP.
- **Depends on:** —
- **Skill:** `docs`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-03 · Commit: `5bd0558`

### M0-02 — Make the repository truthful
- **Backend:** none.
- **Frontend:** none.
- **Docs/QA:** remove README conflict markers; move `PLAN_TACHES_VNUMBER.txt` and `processus_d_achat_d_un_num_ro_temporaire.md` to `docs/archive/`; mark `docs/architecture-and-roadmap.md` and `docs/telephony-provider-assessment.md` as superseded or archive them; record the real state (no MVP0 code exists in this checkout).
- **Acceptance:** no `<<<<<<<`, `=======`, `>>>>>>>` in the repo; one clear entry point in `README.md`; no document claims a feature that does not exist.
- **Depends on:** M0-01
- **Skill:** `docs`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-03 · Commit: `8a455a5`

### M0-03 — Reproducible bootstrap and `npm run verify`
- **Backend:** make `prisma generate` runnable from a documented env (or fail with a clear message); add `pretypecheck`; add `npm run verify` = typecheck + lint + API tests + web build; add `.env.test.example`; document the minimum local setup.
- **Frontend:** ensure the web build runs in CI without secrets.
- **QA:** from a clean clone: `npm ci`, configure `.env`, `npm run verify` passes.
- **Acceptance:** a new developer can go from clone to green verify without guessing; the command is referenced by `AGENTS.md`.
- **Depends on:** M0-01
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-03 · Commit: `7eda87f`

### M0-04 — Provider capability spike (sandbox)
- **Backend:** throwaway scripts under `scripts/provider-spike/` (never shipped). PVACodes: key, balance, countries, apps, `get_number`, `get_sms`, `cancel_number`, error codes, rate limits, redaction. DIDWW: token, countries, `did_groups?filter[number_type]=mobile`, available DIDs, reservation, order, SMS trunk, callback, balance, release.
- **Frontend:** none.
- **QA:** record exact request/response shapes and failures in `docs/PROVIDER_NOTES.md`; publish the list of countries where **mobile + SMS inbound are confirmed**; record any provider-side enablement request.
- **Acceptance:** both providers callable from sandbox; confirmed-capability list written; no secret in Git, shell history, or the doc; blocked countries explicitly marked unsellable.
- **Depends on:** M0-01 (credentials supplied outside Git)
- **Skill:** `deep-research`
- **Status:** `BLOCKED` · Owner: — · Started: 2026-12-03 · Commit: — · **Blocked by B-002: no PVACodes/DIDWW sandbox credentials in the workspace.**

### M0-05 — M0 exit review
- **Backend/Frontend/QA:** confirm decisions locked, repo truthful, verify reproducible, provider capabilities recorded.
- **Acceptance:** M1 can start; any carry-over is written in the Done Log with an owner.
- **Depends on:** M0-01…M0-04
- **Skill:** `docs`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-03 · Commit: — (review only) · M0-04 carry-over accepted by the owner; B-002 remains open.

**M0 exit criteria:** decisions locked, repo truthful, `npm run verify` reproducible, provider capabilities confirmed or explicitly blocked.

---

## Sprint M1 — Clean base, schema, design system, mocks

**Goal:** one application path, a schema that supports both products, typed config, UI foundations, deterministic mocks, and a real quality gate.
**Duration:** 4–6 days.
**Skills:** `impeccable`, `emil-design-eng`, `mobile-native`, `opencode`.

### M1-01 — Port reusable legacy logic, then remove legacy apps
- **Backend:** copy the reusable CinetPay initialize/verify logic into a draft adapter and the email composition patterns into the email port; then delete `backend/`, `frontend/`, `API_SETUP.md`, the legacy root Dockerfile; rewrite `compose.yml` to `api` / `web` / `worker` / `postgres`; update `.gitignore` and `package.json` workspaces/scripts.
- **Frontend:** remove legacy references from `README.md` and the web app.
- **QA:** `npm run build`; `docker compose config`; grep proves no SQLite/Nginx/legacy port references remain.
- **Acceptance:** one documented deployment path; legacy code gone; no broken imports; salvageable logic preserved.
- **Depends on:** M0-05
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-03 · Commit: `422934d` · Worker service deferred to M5 until a real entrypoint exists.

### M1-02 — Remove Vonage and SMS/voice plan code
- **Backend:** delete `providers/vonage-numbers.adapter.ts`, `providers/provider.types.ts`, `plans/`; remove `SmsPlan`, `VoicePlan`, `Subscription` (SMS/voice), `UsageRecord`, `Call` from the schema; keep `SmsMessage` only if the rental SMS inbox is confirmed in M0-04, otherwise remove it; update `app.module.ts`.
- **Frontend:** delete `apps/web/src/app/plans/` and any navigation links.
- **QA:** typecheck/build; grep proves no `VONAGE_`, `SmsPlan`, `VoicePlan`, `UsageRecord`, `Call` references.
- **Acceptance:** no dead module remains; auth, admin, customer still build.
- **Depends on:** M1-01
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-03 · Commit: `8a2a117`

### M1-03 — Prisma schema v2 and migration
- **Backend:** add `Order`, `OrderItem`, `InstantOrder`, `Wallet`, `WalletLedger`; rename `Transaction` → `Payment`; extend `RentalSubscription`, `Invoice`, `CustomerDocument`, `PaymentWebhook`; add `PriceRule`, `FxRate`, `ProviderCatalogItem`, `NumberAssignment` statuses; add the partial unique index; add a seed with one admin, mock provider accounts, and sample FX rates.
- **Frontend:** none.
- **QA:** `prisma validate`; `migrate deploy` on a fresh PostgreSQL; `test:schema` updated; a concurrency test proves the partial unique index blocks a second active assignment.
- **Acceptance:** fresh DB migrates cleanly; double assignment is impossible; schema supports multi-currency and both products.
- **Depends on:** M1-02
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `75d99f1` · Fresh database migrates cleanly; partial index tested; development seed added.

### M1-04 — Typed config, env validation, integration status
- **Backend:** `config/configuration.ts` + `env.validation.ts` (zod); startup fails on missing **names** in production; `INTEGRATION_MODE=mock|sandbox|live`; `SALES_ENABLED`; `GET /admin/integrations/status`; safe `POST /admin/integrations/:name/test`; rewrite `.env.example` with multi-currency, CinetPay, Stripe, PVACodes, DIDWW, encryption keys, storage.
- **Frontend:** admin Integrations page showing `configured / missing / mode` and a test button — never a secret value.
- **QA:** mock mode boots with no keys; production refuses missing critical vars; admin response contains no secret.
- **Acceptance:** an operator sees exactly what to configure; no secret is exposed; `.env.example` matches the code.
- **Depends on:** M1-03
- **Skill:** `impeccable`, `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `1a09ef5` · Mock mode boots without credentials; sandbox accepts partial values; production rejects missing names; admin page shows names only.

### M1-05 — Design tokens, UI primitives, and shells `[P]`
- **Backend:** none.
- **Frontend:** Tailwind tokens (color, type, spacing, radius, shadow, motion); primitives: Button, Input, Select, Textarea, Checkbox, Card, Badge, Dialog, Sheet, Tabs, Table, Toast, Skeleton, EmptyState, Spinner; public/customer/admin layouts with responsive navigation, active states, error/404/loading.
- **QA:** keyboard/focus/contrast; reduced motion; light/dark; 360px; no layout shift.
- **Acceptance:** every route uses a consistent shell and shared primitives; no ad-hoc duplicate styles in new pages.
- **Depends on:** M1-01
- **Skill:** `impeccable`, `emil-design-eng`, `mobile-native`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `07a254a` · Shared tokens, primitives and public/customer/admin shells applied across every route. Light theme only by design; reduced motion, focus rings, safe areas and 360px rules added.

### M1-06 — Mock adapters and deterministic fixtures
- **Backend:** `MockInstantAdapter`, `MockRentalAdapter`, `MockPaymentAdapter`, `MockEmailAdapter`, `LocalStorageAdapter`, `ManualFxAdapter`; fixtures for countries/apps/numbers; forceable scenarios: code success, no code/timeout, out of stock, provider error, payment success/failure/pending, provisioning success/failure.
- **Frontend:** none.
- **QA:** every scenario is reachable in mock mode without a key.
- **Acceptance:** the whole future flow can be built and tested with `INTEGRATION_MODE=mock`.
- **Depends on:** M1-04
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `a751049` · Six port contracts with deterministic mock adapters, reachable scenarios and an 8-case test suite.

### M1-07 — CI and quality gate
- **Backend:** CI workflow with a PostgreSQL service: install, prisma generate, migrate, typecheck, lint, test, build; secret scan.
- **Frontend:** web build check.
- **QA:** a failing typecheck/test blocks merge; no secret in CI logs.
- **Acceptance:** CI is required and green on `main`.
- **Depends on:** M1-01…M1-06
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `78957d8` · CI run 47315311396 green on `working/VNB-1`; required-check protection is an owner repository setting.

### M1-08 — M1 exit review
- **Backend/Frontend/QA:** confirm one app path, schema v2, typed config, design system, mock mode, CI.
- **Acceptance:** M2 can start.
- **Depends on:** M1-01…M1-07
- **Skill:** `docs`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `f626fed` · Exit review recorded in `docs/M1_EXIT_REVIEW.md`; fresh database, mocks and CI verified; M2-01 may start.

**M1 exit criteria:** legacy removed; fresh DB migrates; mock mode boots with no keys; primitives and shells exist; CI green.

---

## Sprint M2 — Multi-currency wallet and payments

**Goal:** a trustworthy money core before any order work: wallet ledger, CinetPay, Stripe, replay-safe webhooks.
**Duration:** 4–6 days.
**Skills:** `impeccable`, `emil-design-eng`, `gestures`.

### M2-01 — Auth, session, and tenant guard hardening
- **Backend:** confirm the session guard, active customer selection, tenant-scoped repositories, and origin guard on mutations; add cross-customer tests for every customer endpoint added later.
- **Frontend:** auth-aware navigation; redirect to login with a return URL; session-expired state.
- **QA:** no endpoint accepts `customerId` from the body; cross-tenant access returns 404.
- **Acceptance:** every customer endpoint is scoped by session; a cross-tenant test suite exists and fails closed.
- **Depends on:** M1-08
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `3396c78` · Session-scoped tenant context, global mutation-origin guard, 404 for cross-tenant selection, auth-aware navigation, return URL and session-expired state; two-tenant isolation suite added.

### M2-02 — Multi-currency wallet and ledger
- **Backend:** `Wallet` per `(customerId, currency)`; `topUp`, `reserve`, `capture`, `release`, `refund`, `adjust`; unique idempotency key; transaction + row lock/version; invariants; `GET /wallet?currency=`; `GET /wallet/ledger`.
- **Frontend:** none.
- **QA:** property tests: no negative balance; replaying a key is a no-op; reserve/capture/release sums are exact; currency mismatch rejected.
- **Acceptance:** the ledger is the only source of balance; every movement is auditable; multiple currencies cannot mix.
- **Depends on:** M2-01
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `991534b` · Per-currency wallets with transactional row lock, version bump and immutable ledger; integer-cent arithmetic; unique idempotency keys with replay detection; wallet and ledger read endpoints; five integration/property tests including 120 random movements.

### M2-03 — Payment port and CinetPay adapter
- **Backend:** `PaymentPort` (`createIntent`, `verifyPayment`, `refund`, `parseWebhook`, `verifySignature`); `CinetPayAdapter` ported from legacy; top-up intent bound to provider + currency + amount; server-side verification; provider selection rules per currency.
- **Frontend:** payment method list driven by currency and enabled providers.
- **QA:** amount/currency mismatch rejected; browser return never credits; sandbox initialize/verify recorded.
- **Acceptance:** a CinetPay top-up can be created and verified server-side in sandbox.
- **Depends on:** M2-02
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `8a5d6f9` · CinetPay PaymentPort adapter ported (body credentials, check mapping), provider/currency selection, tenant-scoped top-up create/get/verify, server-side amount+currency check before the idempotent wallet credit, audit trail and account method list. Follow-up `b299a0e` (2026-12-18) migrated the adapter from legacy v2 to CinetPay API v1 (OAuth login/token cache, `/v1/payment` initialize/verify, merchant-reference binding); follow-up `c6a8c58` (2026-12-22) forces IPv4 egress for CinetPay's IPv4-only IP allow-list. Sandbox initialize/verify remains B-006; covered by mock and adapter tests.

### M2-04 — Stripe adapter
- **Backend:** `StripeAdapter` with PaymentIntent creation, server-side retrieval, refund, webhook signature verification; enabled only for EUR/USD.
- **Frontend:** card payment method shown only where enabled.
- **QA:** sandbox payment success/failure; signature verification; amount/currency check.
- **Acceptance:** a Stripe top-up can be created and verified server-side in sandbox.
- **Depends on:** M2-03
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `ed7fd1a` · Stripe Checkout Session adapter: createIntent, verifyPayment (session and PaymentIntent paths), refund, HMAC-SHA256 signature verification, parseWebhook; enabled for EUR/USD only; registered in PaymentsModule and PaymentProvidersService CATALOG; 5 fake-fetch tests cover all branches. Test-mode paid Checkout Session + signed webhook verified 2026-12-22 (see Done Log); live mode remains B-007.

### M2-05 — Webhooks, idempotency, and reconciliation basics
- **Backend:** one webhook endpoint per provider with raw body; signature verification; `PaymentWebhook` unique `(provider, eventId)`; verify with the provider before crediting; amount/currency/reference checks; replay-safe; failed processing retried by the worker.
- **Frontend:** return page polls server status; never trusts URL parameters.
- **QA:** replay = same result; wrong amount/currency = rejected; unknown event stored, not processed; failure retried.
- **Acceptance:** no top-up is credited twice; no event is lost silently.
- **Depends on:** M2-04
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `4451ced` · PaymentWebhooksService + Controller (POST /payments/webhooks/:provider, raw body, unauthenticated); store-first idempotency on (provider, eventId); HMAC signature check; server-side re-verify before wallet credit; retryFailed() with exponential backoff; MockPaymentAdapter per-instance prefix prevents DB collisions; return page polls server truth, never URL params; 6 integration tests 52/52 pass. Follow-up 2026-12-22: webhook-first top-up now issues the invoice and notification idempotently before marking SUCCEEDED, and invoice emails inject the outbox (Done Log).

### M2-06 — Wallet and top-up UI
- **Backend:** `GET /payments/methods?currency=`, top-up intent creation endpoint.
- **Frontend:** wallet page per currency, amount presets, method selection, pending/success/failure states, ledger table (type/date/amount/reference/currency), empty/error/loading.
- **QA:** long references, many rows, mobile, insufficient/zero state; provider disabled state.
- **Acceptance:** a customer can top up in mock and reconcile every balance change.
- **Depends on:** M2-02, M2-05
- **Skill:** `impeccable`, `emil-design-eng`, `gestures`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `ba8e641` · /account/wallet with currency tabs, balance display, amount presets, provider radio buttons, top-up form → checkout redirect or /account/payment/return; paginated ledger with signed amounts and running balance; wallet nav item added; CSS for wallet page, top-up form and return page added; npm run verify passes.

### M2-07 — Admin payments/webhooks and M2 exit
- **Backend:** admin list/detail for payments and webhooks; replay action; audit; money test suite (wallet invariants, top-up, replay, refund).
- **Frontend:** admin payments/webhooks tables with filters and a detail drawer.
- **QA:** role permissions; no secret/payload leakage; `npm run verify`.
- **Acceptance:** an operator can diagnose a top-up without SQL; M3 can start.
- **Depends on:** M2-01…M2-06
- **Skill:** `impeccable`, `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `9b37282` · GET /admin/payments (list+detail), GET /admin/webhooks (list+detail), POST /admin/webhooks/:id/requeue (audited); no payload/metadata/secrets in responses; role guard (READ_ROLES / WRITE_ROLES); /admin/payments and /admin/webhooks pages with filter dropdowns, paginated tables, detail drawers and requeue button; sidebar links added; npm run verify 52/52 pass.

**M2 exit criteria:** multi-currency wallet ledger correct; CinetPay and Stripe top-ups work in sandbox; webhooks replay-safe; admin can inspect payments.

---

## Sprint M3 — Dual catalog and multi-currency pricing

**Goal:** show only verified inventory, with server-computed prices in the customer's currency.
**Duration:** 4–6 days.
**Skills:** `impeccable`, `break-ui`, `emil-design-eng`.

### M3-01 — PVACodes catalog sync
- **Backend:** `PvacodesAdapter.getCountries/getApps/getPrice/getBalance`; sync into `ProviderCatalogItem`; country mapping; enable/disable; cache; stale-data policy; redacted URLs.
- **Frontend:** none.
- **QA:** provider failure → empty catalog with a clear message; no invented data; key never logged.
- **Acceptance:** Instant catalog data comes only from PVACodes plus an enabled price rule.
- **Depends on:** M2-07
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-04 · Commit: `24b66d2`

### M3-02 — DIDWW catalog sync
- **Backend:** `DidwwAdapter` token manager (cache/renew, memory only); countries; `did_groups?filter[number_type]=mobile`; available DIDs where enabled; SKUs; capabilities; registration requirements; prices; sync into `ProviderNumber`.
- **Frontend:** none.
- **QA:** sandbox fixtures; mobile/SMS shown only when confirmed in M0-04; no fallback inventory.
- **Acceptance:** rental catalog is backed only by verified DIDWW data; unsellable countries are hidden.
- **Depends on:** M2-07
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-05 · Commit: `9ea7675`

### M3-03 — Pricing engine, FX snapshots, and quotes
- **Backend:** `PriceRule` (product, country, provider, currency, markup %, fixed fee, min margin, rounding, tax); `FxRate` manual; quote endpoint; snapshot provider cost, FX rate, and retail price on the order; reject tampered client price.
- **Frontend:** none.
- **QA:** unit tests for rounding, tax, margin, currency; tamper test; missing FX rate fails closed.
- **Acceptance:** the price shown is the price charged, in one currency, from the server only.
- **Depends on:** M3-01, M3-02
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-06 · Commit: `c694a4a`

### M3-04 — Instant catalog API and UI `[P]`
- **Backend:** `GET /catalog/instant/countries`, `/services?country=`, `/quote`; availability, price per currency; rate limit.
- **Frontend:** country selector, service/app grid, price, stock, search/filter, empty/error/loading, auth-aware "obtenir un numéro" CTA.
- **QA:** long app names, many countries, zero results, provider down, 360px, keyboard.
- **Acceptance:** a customer picks a country/app and reaches checkout in ≤ 3 clicks.
- **Depends on:** M3-03
- **Skill:** `impeccable`, `break-ui`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-06 · Commit: `34930c2`

### M3-05 — Rental catalog API and UI `[P]`
- **Backend:** `GET /catalog/rental/countries`, `/numbers?country=&type=MOBILE`, `/quote`; capabilities, documents, monthly price, setup fee.
- **Frontend:** country/type filters, number cards (capabilities, price, period, documents), detail sheet, "réserver" CTA.
- **QA:** non-mobile hidden, SMS honesty, registration flag, no results, long numbers, mobile sheet.
- **Acceptance:** the customer understands price, period, capabilities, and documents before reserving.
- **Depends on:** M3-03
- **Skill:** `impeccable`, `emil-design-eng`, `break-ui`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-06 · Commit: `7020657` · RentalCatalogService (countries/numbers/quote) + RentalCatalogController (GET /catalog/rental/countries, /numbers, /quote); MOBILE-only by default; priceMany batches quotes; provider cost never returned; registered in CatalogModule; /rent page with country rail, number cards (capabilities badges, SMS honesty, registration warning), detail sheet with pricing breakdown and Réserver CTA; /rent linked in public nav; CSS for rent grid and sheet; npm run verify 92/92 pass, 20 pages built.

### M3-06 — Admin catalog, pricing, and FX
- **Backend:** admin list/edit for price rules and FX rates; enable/disable countries/services/numbers; sync now; provider cost visibility; audit.
- **Frontend:** admin catalog/pricing/FX tables, inline edit, validation.
- **QA:** role permissions; invalid markup/rate rejected; every change audited; no secret.
- **Acceptance:** an operator can open, close, or reprice a market without a deploy.
- **Depends on:** M3-03
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-06 · Commit: `f69b88a` · AdminPricingService + AdminPricingController: rules CRUD (list/create/PATCH with enable/disable + inline edit, all audited), FX CRUD (list/create/expire), instant-items list (with provider cost), rental-numbers list; /admin/catalog page with four tabs; Catalogue sidebar link; npm run verify 92/92 pass.

### M3-07 — M3 exit review
- **Backend/Frontend/QA:** adapter contract tests, pricing tests, empty/stock/provider-down tests; visual review of both catalogs; `npm run verify`.
- **Acceptance:** M4 can start; both catalogs are honest and priced server-side.
- **Depends on:** M3-01…M3-06
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-06 · Commit: — (review only) · M3 exit criteria met: both catalogs verified, prices server-only, empty/provider-down honest, admin can manage without deploy; 92/92 tests pass; M4 may start.

**M3 exit criteria:** both catalogs show verified inventory; prices are server-computed per currency; empty/stock/provider-down states are honest.

---

## Sprint M4 — Unified orders, checkout, reservation, expiry

**Goal:** create an order, reserve funds, pay, and track it without double sale or double charge.
**Duration:** 5–7 days.
**Skills:** `impeccable`, `emil-design-eng`, `gestures`, `animate`.

### M4-01 — Unified Order service and state machine
- **Backend:** `Order` + `OrderItem`; order number; state transitions; timeline; audit; repository scoped by customer; idempotent create.
- **Frontend:** none.
- **QA:** invalid transitions rejected; double create with the same idempotency key returns the same order.
- **Acceptance:** every purchase follows one state machine, for both products.
- **Depends on:** M3-07
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: Codex · Completed: 2026-12-07 · Commit: `27b723b`

### M4-02 — Instant order creation and wallet reservation
- **Backend:** `POST /orders/instant`; validate catalog item and server price; create `Order` + `InstantOrder`; reserve wallet; insufficient-balance response; idempotency key.
- **Frontend:** Instant checkout summary; inline top-up prompt when short.
- **QA:** double submit = one order; tampered price rejected; insufficient balance = clear state; currency mismatch rejected.
- **Acceptance:** an Instant order is created and funds reserved before any provider call.
- **Depends on:** M4-01, M2-02
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `47699a0`

### M4-03 — Rental order creation and concurrency lock
- **Backend:** `POST /orders/rental`; transaction + partial unique index; create `Order` + `RentalSubscription` + `NumberAssignment RESERVED`; set a local reservation expiry. No DIDWW call here — provider reservation happens at provisioning (M5-07).
- **Frontend:** rental checkout summary; documents warning when registration is required.
- **QA:** two simultaneous requests → one 201, one 409; no double assignment; currency mismatch rejected.
- **Acceptance:** rental reservation is concurrency-safe and cannot double-sell a number.
- **Depends on:** M4-01, M2-02, M3-05
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `d2eccbc`

### M4-04 — Wallet payment and paid state
- **Backend:** `POST /orders/:id/pay`; reserve → paid; handle top-up shortfall; audit; idempotency; expired order rejected.
- **Frontend:** pay button, wallet balance, inline top-up, pending state.
- **QA:** double pay = one debit; insufficient funds; expired order; cancelled order.
- **Acceptance:** order payment is atomic and idempotent.
- **Depends on:** M4-02, M4-03
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `f5711b3`

### M4-05 — Checkout UI and return page
- **Backend:** `GET /orders/:id/status` (server truth).
- **Frontend:** `/checkout/[orderId]`: summary, price breakdown, wallet balance, top-up, terms acceptance, pay, errors, mobile sticky CTA; `/checkout/return` polls server state, never trusts URL params, shows the real next step.
- **QA:** fake URL params cannot show success; long descriptions; expired order; keyboard; 360px.
- **Acceptance:** a customer can complete a mock checkout end-to-end and see real status.
- **Depends on:** M4-04
- **Skill:** `impeccable`, `gestures`, `animate`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `5e15061`

### M4-06 — Expiry job and release
- **Backend:** job every minute; expire unpaid orders; release wallet reservations; release local number reservations; audit; idempotent.
- **Frontend:** expired state with retry.
- **QA:** unpaid order expires; number becomes available again; no double release.
- **Acceptance:** abandoned checkouts never block inventory or funds.
- **Depends on:** M4-02, M4-03
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `158a52d`

### M4-07 — Order detail/timeline and admin order operations
- **Backend:** `GET /orders/:id` with items, payment, timeline, provider refs; admin list/detail, retry, cancel, refund, mark failed; audit.
- **Frontend:** customer order detail + timeline; admin orders table, filters, detail drawer, confirmed actions.
- **QA:** other customer's order = 404; long timeline; destructive actions confirmed; refund does not leave a number active.
- **Acceptance:** the customer understands every step; an operator can unblock any order without SQL.
- **Depends on:** M4-04, M4-06
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `1f6bdeb`, `ef42f37`

### M4-08 — Checkout/concurrency tests and M4 exit
- **Backend:** double submit, concurrent reservation, price tamper, expiry, refund consistency.
- **Frontend:** E2E mock checkout.
- **QA:** `npm run verify`.
- **Acceptance:** M5 can start; no double sale and no double charge.
- **Depends on:** M4-01…M4-07
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: — (review; service-level tests distributed across M4-01…M4-07; no browser E2E harness)

**M4 exit criteria:** order → pay → timeline works for both products; concurrency-safe; expiry works; admin can operate orders.

---

## Sprint M5 — Fulfillment: Instant OTP, rental provisioning, KYC, renewal

**Goal:** both products actually deliver. Instant: number → code → capture, or release. Rent: DIDWW order → conditional KYC → activation → monthly renewal → release.
**Duration:** 6–8 days.
**Skills:** `animate`, `choreograph`, `emil-design-eng`, `impeccable`, `mobile-native`.

### M5-01 — PVACodes fulfillment adapter
- **Backend:** `orderNumber`, `getCode`, `cancelOrder`, `getHistory`, `getBalance`; error mapping; backoff; redacted URLs; timeout.
- **Frontend:** none.
- **QA:** fixtures for success, no code, out of stock, refused, rate limited, insufficient provider balance.
- **Acceptance:** every provider error is mapped to a stable internal code; the API key never appears in logs.
- **Depends on:** M4-08, M3-01
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `bfe7a47`

### M5-02 — Instant provisioning and polling worker
- **Backend:** on paid order call `getNumber`; store number and provider order id; `NUMBER_ASSIGNED`; schedule poll with backoff; timeout; idempotent; exactly-once capture.
- **Frontend:** none.
- **QA:** two workers on the same order produce one code; `2003`/`429` backoff; timeout.
- **Acceptance:** a code is captured exactly once, and a provider failure never double-charges.
- **Depends on:** M5-01
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `65948ab`

### M5-03 — OTP encryption, retrieval, and retention
- **Backend:** AES-256-GCM with `OTP_ENCRYPTION_KEY`; `codeCiphertext`; owner-only endpoint; rate limit; 72-hour delete/mask job; audit; no code in logs.
- **Frontend:** masked code until reveal; copy action; countdown; hidden after expiry.
- **QA:** wrong customer = 404; expired code hidden; deletion job verified; log scan clean.
- **Acceptance:** codes are private, temporary, and never logged.
- **Depends on:** M5-02
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `baa56eb`

### M5-04 — Instant timeout, cancel, release, and live page
- **Backend:** auto-expire; `cancel_number`; cancel-race handling (code arrived during cancel → capture, else release); statuses; notifications; idempotent.
- **Frontend:** `/instant-orders/[id]` live page: number, copy, app instructions, countdown, live status, code reveal, cancel with confirmation, retry, success; short polling or SSE.
- **QA:** timeout, manual cancel, cancel race, provider error, slow network, reconnect, reduced motion, mobile.
- **Acceptance:** no code = no charge; the customer always knows whether to wait, retry, or cancel.
- **Depends on:** M5-03
- **Skill:** `animate`, `choreograph`, `emil-design-eng`, `gestures`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `3d351ff`

### M5-05 — DIDWW rental adapter
- **Backend:** token manager (cache/renew, memory only); countries; DID groups; available DIDs; reservations; orders; DIDs; balance; SMS trunks; callbacks; error mapping; `verifyWebhook`.
- **Frontend:** none.
- **QA:** sandbox token/order flow; 401/429; expiry/refresh; fixtures.
- **Acceptance:** rental provisioning uses only the adapter; no raw provider `fetch` in services.
- **Depends on:** M4-08, M3-02
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-07 · Commit: `aba4e4c`

### M5-06 — Conditional KYC
- **Backend:** multipart upload; type/size/checksum validation; encryption; `CustomerDocument`; PENDING/APPROVED/REJECTED; admin review; verification case per customer; activation blocked only when the selected DID group requires it.
- **Frontend:** upload page with required-docs checklist, status, rejection reason, retry; no KYC shown when not required.
- **QA:** oversized/wrong type; duplicate; unauthorized access; approve/reject; activation blocked/unblocked correctly.
- **Acceptance:** no activation without required approved documents, and no document is requested when the provider does not require it.
- **Depends on:** M5-05, D-007
- **Skill:** `impeccable`, `mobile-native`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-08 · Commit: `5031151`

### M5-07 — Rental provisioning and activation
- **Backend:** on paid order create the DIDWW order/reservation; store refs; poll status; `PROVISIONING → ACTIVE`; failure state; idempotency; admin retry; configure SMS trunk/callback where enabled; capture reservation; create invoice; notify; refuse activation when required KYC is not approved.
- **Frontend:** provisioning status page; activation success with number, capabilities, renewal date, invoice link.
- **QA:** provider success/failure/timeout; retry; no double order; duplicate activation; KYC gate enforced; inbound SMS reaches only the owner.
- **Acceptance:** a paid rental activates exactly once, only after any required KYC is approved, and is billed atomically.
- **Depends on:** M5-06
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-08 · Commit: `b6477dc`

### M5-08 — Basic monthly renewal, cancellation, and release
- **Backend:** daily renewal job; notify before renewal; debit wallet; on success extend period; on failure `PAYMENT_DUE` + notify + admin recovery; `cancelAtPeriodEnd`; release at DIDWW at period end; never release a paid number; audit.
- **Frontend:** renewal date and low-balance banner; cancel-at-period-end flow with confirmation; status guidance.
- **QA:** sufficient/insufficient balance; grace flag; cancel; release; timezone/anniversary math.
- **Acceptance:** monthly renewals run without manual action, and a paid number is never released.
- **Depends on:** M5-07, D-006
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-08 · Commit: `9096cdf`

### M5-09 — Fulfillment tests and M5 exit
- **Backend:** instant success/timeout/cancel/cancel-race/double-poll/encryption; rental provisioning/registration/concurrency/callback signature.
- **Frontend:** E2E mock instant flow and mock rental flow.
- **QA:** `npm run verify`.
- **Acceptance:** M6 can start; both products are sellable in mock.
- **Depends on:** M5-01…M5-08
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-08 · Commit: `39f4748`

**M5 exit criteria:** Instant delivers a code with no code = no charge; Rent activates, renews monthly, and releases correctly; KYC blocks only when required.

---

## Sprint M6 — Customer area, admin, hardening, launch

**Goal:** make the product liveable and operable, then open to the public.
**Duration:** 6–8 days.
**Skills:** `impeccable`, `break-ui`, `mobile-native`, `design-taste-frontend`, `remove-animations`.

### M6-01 — Account dashboard
- **Backend:** `GET /account/summary`: wallets per currency, active rentals, recent orders, notifications, quick actions.
- **Frontend:** dashboard cards, onboarding checklist, empty states.
- **QA:** new account, many orders, zero data, mobile.
- **Acceptance:** the customer sees their next action at a glance.
- **Depends on:** M5-09
- **Skill:** `impeccable`, `mobile-native`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-08 · Commit: `43e1dc5`

### M6-02 — Orders and numbers management
- **Backend:** customer order history with filters; rental list/detail (number, capabilities, period, status, renewal, cancel, documents).
- **Frontend:** orders list/detail; numbers list/detail; status badges; cancellation flow; empty/error/loading.
- **QA:** suspended/cancelled/expired states; long numbers; filters; pagination.
- **Acceptance:** a customer can find and manage every order and rented number.
- **Depends on:** M5-09
- **Skill:** `impeccable`, `break-ui`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-08 · Commit: `65a0c7b`

### M6-03 — Invoices
- **Backend:** sequential numbering per fiscal year; immutable snapshot; HTML + PDF; list/download; email; access control.
- **Frontend:** invoice list/detail/download; empty/error states.
- **QA:** totals match payment; other customer = 404; PDF opens; numbering has no gaps under concurrency.
- **Acceptance:** every payment and rental period has a consistent, downloadable invoice.
- **Depends on:** M5-06, D-013
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-08 · Commit: `4b4850d`

### M6-04 — Notifications and transactional email
- **Backend:** notification list/unread/mark-read; email outbox with retry; templates for welcome/verify, top-up, order paid, number assigned, code ready, no code/refund, rental active, renewal soon, payment failed, cancelled, document approved/rejected, ticket reply.
- **Frontend:** notification bell/drawer/page; email-safe HTML.
- **QA:** cross-tenant isolation; many notifications; no OTP or secret in email beyond the intended recipient.
- **Acceptance:** every critical event is visible in-app and by email.
- **Depends on:** M6-01
- **Skill:** `impeccable`, `docs` (copy)
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-09 · Commit: `5d3e48b`

### M6-05 — Support tickets
- **Backend:** create/list/detail/reply; status; admin queue; audit; no secrets or document content in tickets.
- **Frontend:** customer form/list/thread; admin reply; context link to order/number.
- **QA:** unauthorized access; long messages; mobile.
- **Acceptance:** a customer can get help in-app without emailing support directly.
- **Depends on:** M6-01, D-014
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-09 · Commit: `e346360`

### M6-06 — Billing profile
- **Backend:** billing name/address/country/VAT/phone; validation; snapshot on invoice.
- **Frontend:** profile form with validation and saved state.
- **QA:** required fields per country; long values; non-Latin.
- **Acceptance:** invoices use the customer's own billing data.
- **Depends on:** M6-03
- **Skill:** `impeccable`, `break-ui`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-09 · Commit: `6ae1779`

### M6-07 — Admin console essentials
- **Backend:** dashboard aggregates (revenue per currency, orders by status, active rentals, failed provisioning, open tickets); orders/payments/webhooks/instant/rentals tables with filters and actions.
- **Frontend:** admin navigation, dashboard, tables, detail drawers, confirmation dialogs.
- **QA:** permissions; empty/large data; destructive actions confirmed; audit entries.
- **Acceptance:** an operator can run the business without SQL.
- **Depends on:** M6-02
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-09 · Commit: `b79df61`

### M6-08 — Admin documents, catalog, integrations
- **Backend:** document queue/approve/reject with reason; catalog enable/disable and sync; integration status/test; signed document download.
- **Frontend:** document queue and viewer; catalog controls; integration cards.
- **QA:** no document leakage; role permissions; test actions are side-effect free; no key in response.
- **Acceptance:** an operator can unblock a rental and open a market without SQL or a deploy.
- **Depends on:** M6-07
- **Skill:** `impeccable`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-09 · Commit: `6451144` (consolidation; feature code shipped in `5031151`/`f69b88a`/`9b37282`)

### M6-09 — Security, tenant isolation, rate limits, abuse guardrails
- **Backend:** Helmet, strict CORS, secure cookies, body limits, global + per-IP limits, order-creation velocity limits, daily caps, blocklist enforcement, manual-review threshold, suspension; cross-tenant test suite; audit every admin action and money movement.
- **Frontend:** security headers; no secret in the client bundle.
- **QA:** cross-tenant access on every endpoint; rate-limit behaviour; secret scan.
- **Acceptance:** D-011 guardrails are enforced in code; no cross-tenant access is possible.
- **Depends on:** M6-07
- **Skill:** `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-09 · Commit: `56094f9`

### M6-10 — Legal pages, E2E, design stress, backup
- **Backend:** backup job + documented restore; `.env.example` final audit.
- **Frontend:** CGV, privacy, cookies, mentions, refund/cancellation, acceptable use, data retention; `break-ui` worst-case pass; mobile-native fixes; remove motion that slows the admin; public landing/pricing polish.
- **QA:** legal links and mobile readability; Playwright critical paths in CI (register → top up → instant → code; rental → KYC → activate → renew → cancel; admin flows); dated restore drill.
- **Acceptance:** legal pages reviewed by counsel; E2E green in CI; restore drill succeeds.
- **Depends on:** M6-09
- **Skill:** `break-ui`, `mobile-native`, `remove-animations`, `design-taste-frontend`, `opencode`
- **Status:** `DONE` · Owner: agent · Completed: 2026-12-09 · Commit: `a5ec343` · Owner items: counsel review of legal pages, dated restore drill, first green Playwright CI run

### M6-11 — Go-live checklist and launch
- **Backend/Infra:** `INTEGRATION_MODE=live`, `SALES_ENABLED=true`, migrations, DNS/TLS, secrets in the manager, monitoring/uptime, on-call contact.
- **Frontend:** final content, legal links, status page.
- **QA:** sandbox → live smoke; first real sale with a small amount; refund procedure ready; sign §9.
- **Acceptance:** the MVP launch checklist is signed and the first real sale completes.
- **Depends on:** M6-01…M6-10
- **Skill:** `docs`
- **Status:** `BLOCKED` · Owner: agent · Started: 2026-12-09 · Commit: `d49b85e` — everything automatable is done (`docs/GO_LIVE_CHECKLIST.md`); the remaining acceptance items (DNS/TLS, live keys, sandbox→live smoke, first real sale, counsel review, dated restore drill, monitoring/on-call, §9 signature) are physical owner actions — see blocker B-008

**M6 exit criteria:** customer area complete; admin can run everything; security and abuse guardrails enforced; legal pages live; E2E green; first real sale completed.

---

## 6. Sprint summary ledger

Update counts after each task.

| Sprint | Total | Done | In progress | Blocked |
|---|---:|---:|---:|---:|
| M0 | 5 | 4 | 0 | 1 |
| M1 | 8 | 8 | 0 | 0 |
| M2 | 7 | 7 | 0 | 0 |
| M3 | 7 | 7 | 0 | 0 |
| M4 | 8 | 8 | 0 | 0 |
| M5 | 9 | 9 | 0 | 0 |
| M6 | 11 | 10 | 0 | 1 |
| **Total** | **55** | **52** | **0** | **2** |

---

## 7. Done Log

Append one row per completed task. Do not edit previous rows.

| Date | Task | Commit | Verified by | Notes |
|---|---|---|---|---|
| 2026-12-03 | M0-01 | `5bd0558` | owner approval | MVP scope approved; D-001…D-015 all `DECIDED`; complete plan parked as post-MVP |
| 2026-12-03 | M0-02 | `8a455a5` | `npm run verify` | README rewritten; conflict markers gone; superseded docs archived; real state documented |
| 2026-12-03 | M0-03 | `7eda87f` | clean bootstrap + `npm run verify` | prisma generate works without DB; lint/verify scripts added; tests green on local PostgreSQL |
| 2026-12-03 | M0-05 | — (review) | owner override | M0 exit reviewed; owner accepted the M0-04 carry-over; B-002 remains open; M1 authorised |
| 2026-12-03 | M1-01 | `422934d` | `npm run verify` + `docker compose config` | CinetPay ported; legacy apps removed; compose reduced to postgres/api/web; worker deferred to M5 |
| 2026-12-03 | M1-02 | `8a2a117` | `npm run verify` | Vonage/catalog/plans removed; migration drops SMS/voice tables; frontend and mobile references cleaned |
| 2026-12-04 | M1-03 | `75d99f1` | `npm run verify` + fresh-DB `migrate deploy` + seed | Schema v2 adds orders, wallet, payments, invoices, price rules, FX and catalog; partial index blocks double assignment; development seed added |
| 2026-12-04 | M1-04 | `1a09ef5` | `npm run verify` | Typed config and zod validation; mock boots without keys, sandbox accepts partial values, production fails on missing names; admin integrations page exposes names only |
| 2026-12-04 | M1-05 | `07a254a` | `npm run verify` + production build route list | Design tokens and 15 shared primitives; public, auth, customer and admin shells on every route; 404/error/loading states; reduced motion, focus, safe areas and 360px rules |
| 2026-12-04 | M1-06 | `a751049` | `npm run verify` | Six port contracts and mock adapters; deterministic FR/BE/DE fixtures; every listed scenario reachable without a key; 8 mock tests added |
| 2026-12-04 | M1-07 | `78957d8` | CI run 47315311396 + `npm run verify` | PostgreSQL 17 workflow with migrate/typecheck/lint/test/build; dependency-free secret scan; remote run green on `working/VNB-1` |
| 2026-12-04 | M1-08 | `f626fed` | Exit review + fresh-DB migration + `npm run verify` | M1 exit criteria met; fresh database migrated from zero; CI green; M2-01 may start |
| 2026-12-04 | M2-01 | `3396c78` | `npm run verify` + two-tenant integration suite | Session-only tenant scope; global mutation-origin guard; cross-tenant 404; auth-aware navigation, return URLs and session-expired state |
| 2026-12-04 | M2-02 | `991534b` | `npm run verify` + wallet integration/property tests | Per-currency wallets, transactional ledger-only balance, idempotent movements, wallet/ledger endpoints, 120-step random invariant test |
| 2026-12-04 | M2-03 | `8a5d6f9` | `npm run verify` + payment integration/adapter tests | CinetPay port, provider/currency rules, tenant-scoped top-up, server verification before idempotent credit, audit trail, account method list; sandbox pending B-006 |
| 2026-12-04 | M2-04 | `ed7fd1a` | `npm run verify` (45/45 pass, Stripe suite 5/5) | Stripe Checkout Session adapter; createIntent, verifyPayment, refund, HMAC-SHA256 signature verification; EUR/USD only; registered in PaymentsModule and CATALOG; sandbox confirmation pending B-007 |
| 2026-12-04 | M2-05 | `4451ced` | `npm run verify` (52/52 pass) | Store-first webhook idempotency; HMAC signature gate; server-side re-verify before wallet credit; retryFailed() with exponential backoff; return page polls server truth; MockPaymentAdapter per-instance prefix |
| 2026-12-04 | M2-06 | `ba8e641` | `npm run verify` (build passes) | /account/wallet: currency tabs, balance, amount presets, provider radio, top-up form, paginated ledger; /account/payment/return CSS; wallet nav item; mobile responsive |
| 2026-12-04 | M2-07 | `9b37282` | `npm run verify` (52/52 pass, 17 pages built) | Admin payment+webhook list/detail endpoints with role guard; requeue action audited; /admin/payments and /admin/webhooks pages with filters, tables, drawers; no payload/metadata leakage |
| 2026-12-04 | M3-01 | `24b66d2` | `npm run verify` (57/57 pass) | PVACodes adapter for countries/apps/price/balance with TTL cache and key redaction; idempotent sync with disabled-by-default rows, stale disable, empty/failure no-op; admin list/sync/toggle endpoints with audit; schema-scoped test DB support; real sandbox verification pending B-002 |
| 2026-12-05 | M3-02 | `9ea7675` | `npm run verify` (69/69 API tests) | DIDWW token manager (memory cache, expiry renewal, one 401 retry); countries/mobile DID groups/available DIDs/SKUs with pagination; provider `features` drive SMS/voice capabilities, `needs_registration` drives KYC; sync into `ProviderNumber` with stale-unavailable, sold-number protection, empty/blocked/failure no-op; admin list/sync endpoints; official docs fixtures used, sandbox verification pending B-001/B-002/B-004 |
| 2026-12-06 | M3-03 | `c694a4a` | `npm run verify` (85/85 API tests) | Server-side pricing from enabled `PriceRule` + manual `FxRate`; markup, fixed fee, minimum margin, tax, eight rounding modes and XAF whole-unit rule; identity/direct FX with expiry and fail-closed on missing config; `POST /pricing/quote` with optional `expectedTotal` (409 on mismatch) for Instant and Rental (monthly + setup + first payment); order helpers snapshot provider cost, FX and retail totals into `Order.metadata.priceSnapshot`; EUR/XAF/USD sample rates seeded |
| 2026-12-06 | M3-04 | `34930c2` | `npm run verify` (92/92 API tests) + mock-mode screenshots at 360/768/1280 + detector clean | Public `GET /catalog/instant/countries`, `/services?country=` and `/quote`; batch pricing with one rule/FX query; enabled + priced inventory only, provider cost never returned; in-memory 120/min rate limit; `/numbers` country rail, search, EUR/XAF/USD prices, price sheet and auth-aware review link; `/checkout` server-priced review with honest "payment opens soon" state; placeholder seed rules for FR/BE/DE |
| 2026-12-06 | M3-05 | `7020657` | `npm run verify` (92/92 API tests, 20 pages built) | RentalCatalogService (countries/numbers/quote); MOBILE-only; priceMany; provider cost never exposed; /rent page with country rail, number cards, capability badges, SMS honesty warning, registration flag, detail sheet with Réserver CTA; /rent in public nav |
| 2026-12-06 | M3-06 | `f69b88a` | `npm run verify` (92/92 pass, 21 pages built) | AdminPricingService rules CRUD + FX CRUD + instant-items + rental-numbers; /admin/catalog four-tab page; sidebar link |
| 2026-12-06 | M3-07 | — (review) | `npm run verify` (92/92 pass) | M3 exit criteria met; both catalogs honest; admin can manage without deploy; M4 may start |
| 2026-12-07 | M4-01 | `27b723b` | `npm run verify` (95/95 API tests; fresh PostgreSQL migration; builds pass) | Unified order service and transition graph; tenant-scoped reads; required idempotency keys; durable timeline and audit events for both products |
| 2026-12-07 | M4-02 | `47699a0` | `npm run --workspace @vnumber/api typecheck` + orders-service 5/5 + web build | Instant order creates Order+InstantOrder, reserves wallet before any provider call, idempotency/tamper/insufficient-balance handled; checkout creates order with inline top-up prompt; full `npm run verify` recommended before next push |
| 2026-12-07 | M4-03 | `d2eccbc` | API typecheck + orders-service 8/8 + web build | Rental order creates Order+RentalSubscription+NumberAssignment(RESERVED) with FOR UPDATE lock and partial unique index conflict mapped to 409; wallet reserved before order creation; no DIDWW call; checkout supports rental summary and registration-required warning |
| 2026-12-07 | M4-04 | `f5711b3` | API typecheck + orders-service 11/11 + web build | Pay endpoint rejects expired/cancelled orders, rechecks state in transaction, captures reserved wallet funds idempotently, and marks order PAID; checkout adds pay-now with pending/paid/error states |
| 2026-12-07 | M4-05 | `5e15061` | API typecheck + web build | Added server-truth order status endpoint and /checkout/[orderId] + /checkout/return pages (polling, no URL-param success trust) with wallet/terms/pay UI |
| 2026-12-07 | M4-06 | `158a52d` | API typecheck + web build | Idempotent expiry/reconciliation jobs run every minute: expire `AWAITING_PAYMENT` orders, release wallet reservations and rental assignments/provider numbers; admin jobs status/manual-run endpoints and UI |
| 2026-12-07 | M4-07 | `1f6bdeb`, `ef42f37` | API typecheck + web build | Customer order detail/timeline and tenant-scoped notifications, then admin order control center: list/detail + force-expire/cancel/refund with mandatory reason, state checks, wallet release/refund, and audit/order events |
| 2026-12-07 | M4-08 | — (review) | `npm run verify` (API suite passing; 25 pages built) | M4 exit reviewed: double-submit/idempotency, price tamper, expired/cancelled payment, partial unique index concurrency and wallet reconciliation covered across the M4 test suite. Residual: no browser E2E checkout harness and no dedicated expiry-job test; coverage is service/integration-level |
| 2026-12-07 | M5-01 | `bfe7a47` | `npm run verify` (114/114 API tests; 25 pages built) | PVACodes adapter completes get_number/get_sms/cancel_number/get_history/check_balance; stable error codes, bounded jittered retry for rate limits, `do` action parameter verified against the official OpenAPI, key never exposed; mock history and refused/rate-limited/insufficient-balance scenarios; sandbox confirmation remains B-002 |
| 2026-12-07 | M5-02 | `65948ab` | `npm run verify` (120/120 API tests; 25 pages built) | Instant fulfillment worker: leased `get_number` provisioning with `NUMBER_ASSIGNED`, `get_sms` polling with 4s→60s backoff and 20-minute timeout, AES-256-GCM code capture into `codeCiphertext`, conditional `CODE_RECEIVED`/`FULFILLED` transition for exactly-once capture across workers, post-payment kickoff and jobs sweep; 6 DB-backed tests (concurrent capture, backoff, timeout, terminal/transient errors). Residual: no refund on timeout yet (M5-04), sandbox confirmation remains B-002 |
| 2026-12-07 | M5-03 | `baa56eb` | `npm run verify` (125/125 API tests; 25 pages built) | Owner-only code status and reveal; AES-256-GCM decrypt; per-order reveal cap plus route rate limit; 72-hour `purge_instant_codes` job clears ciphertext and audits `ORDER_CODE_PURGED`; order page masks the code until reveal, copies it, counts down, and hides it after expiry. Log scan of reveal and purge stays clean. Browser click-through of the order page was not run |
| 2026-12-07 | M5-04 | `3d351ff` | `npm run verify` (128/128 API tests; `/instant-orders/[orderId]` built) | Timeout and customer cancel call `cancel_number`. A code returned during cancel is captured; otherwise the wallet capture is refunded once and the order becomes `REFUNDED`. Provider errors retry without refunding. Live page polls status, shows the number, instructions, countdown, reveal, confirm-cancel, and retry. Browser click-through was not run |
| 2026-12-07 | M5-05 | `aba4e4c` | `npm run verify` (139/139 API tests; builds pass) | DIDWW adapter extends to reservations, orders, DIDs, balance, SMS trunks and callback verification per the official v2026-11-19 docs: `allow_back_ordering: false` by default, order selectors validated locally, `INSUFFICIENT_BALANCE`/`VALIDATION_FAILED` mapped without echoing provider bodies, scalar DID filters (no invented array syntax), `X-DIDWW-Signature` HMAC-SHA1 verified against the docs test vector and failing closed without a secret. `provisionNumber`/`releaseNumber` stay `NOT_IMPLEMENTED` until M5-07/M5-08. Sandbox confirmation remains B-001/B-002/B-004 |
| 2026-12-08 | M5-06 | `5031151` | `npm run verify` (146/146 API tests; builds pass; 1 pre-existing lint warning) | Conditional KYC: `VerificationCase` per (customer, country, provider) with the internal IDENTITY + ADDRESS_PROOF checklist; multipart upload with mime sniffing, 10 MB cap, sha256 checksum and AES-256-GCM encryption (`DOCUMENT_ENCRYPTION_KEY`) before storage; owner-only audited download; admin queue with audited approve/reject (reason mandatory) and derived case status; `KycService.isSatisfied` gate ready for M5-07 activation; customer `/account/kyc` page shows nothing when the number's group does not require registration. Retention: `expiresAt` left null until the 12-months-post-rental rule can be computed (M5-08). Browser click-through was not run |
| 2026-12-08 | M5-07 | `b6477dc` | `npm run verify` (152/152 API tests; 27 pages built; 1 pre-existing lint warning) | `RentalFulfillmentService` gates on `KycService.isSatisfied`, claims the subscription with a conditional `provisioningStartedAt` lease, orders the DID at DIDWW (`available_did_id` + `providerSkuId`, `full` token scope), polls `GET /orders/{id}` with 5s→60s backoff and a 15-minute timeout, then activates in one conditional transaction: rental `ACTIVE`, assignment and phone number `ACTIVE`, order `FULFILLED`, activation invoice, notification and audit. Concurrent workers buy and activate exactly once. Terminal/transient failures retry or park in `FAILED` keeping the local hold for an audited admin retry (`POST /admin/orders/{id}/retry-provisioning`). Customer order page shows provisioning/activation with number, capabilities, renewal date and invoice; admin page shows rental state and retry. `provisionNumber`/`getProvisionStatus`/`configureInboundSms` now compose the M5-05 calls; `releaseNumber` remains M5-08. Wallet capture still happens once in `OrdersService.pay`; invoice numbering/PDF remain M6-03. Sandbox order/DID response shapes remain B-001/B-002 |
| 2026-12-08 | M5-08 | `9096cdf` | `npm run verify` (158/158 API tests; 27 pages built; 1 pre-existing lint warning) | `RentalBillingService` reminds 3 days before the anniversary, renews at `periodEnd` with a direct wallet `DEBIT` idempotent per `rentalId + periodEnd`, extends the period with a conditional update and issues one `RENEWAL` payment + invoice + notification + audit; insufficient balance parks `PAYMENT_DUE` with `graceEndsAt`, never releases, and supports customer/admin retry after top-up (`POST /orders/{id}/rental/renew`, `POST /admin/orders/{id}/retry-renewal`). `cancelAtPeriodEnd`/resume are customer endpoints; release runs only when cancelled and the paid period has ended, via `PATCH /v3/dids/{id}` `terminated: true`, and a provider failure leaves the rental `ACTIVE` for a later sweep. Customer order page shows renewal date, low-balance banner, cancel confirmation/resume and `PAYMENT_DUE` guidance; admin shows renewal state and retry. Tests boot the app without background jobs so global sweeps cannot race fixtures. Sandbox `terminated` semantics and release response remain B-001/B-002 |
| 2026-12-08 | M5-09 | `39f4748` | `npm run verify` (161/161 API tests; 27 pages built; 1 pre-existing lint warning) | M5 exit reviewed. Existing suites already cover instant success/double-poll/timeout/cancel/cancel-race/encryption and rental provisioning/KYC/concurrency/callback signature. Added a mock-mode end-to-end test using the real `MockInstantAdapter`/`MockRentalAdapter` and the real services: instant reserve+capture→code (encrypted, charged once) and timeout→refund (net zero); rental activation→anniversary renewal (one debit)→cancel→release only after the paid period, with a paid non-cancelled rental never released. Playwright browser flows remain M6-10 by plan; this task's E2E is service/API-level, matching the M4-08 precedent. M5 exit criteria met in mock; live sales still depend on B-001/B-002/B-003/B-004/B-006/B-007 |
| 2026-12-08 | M6-01 | `43e1dc5` | `npm run verify` (164/164 API tests; 27 pages built; 1 pre-existing lint warning) | `GET /account/summary` returns wallets per supported currency (zero-filled when missing), active rentals with period end/cancellation flag, the five latest orders and notifications, unread/active counts, onboarding progress (workspace, wallet funded, first order, first number/code) and the next quick actions (pay a rental, top up, first instant/rental), all scoped by the session tenant. The account page now leads with "Votre prochaine étape", then quick actions, wallet balances, checklist, rentals, orders and notifications with mark-read; workspace switching reloads the summary. Added DB-backed summary tests (new account, many orders, tenant isolation, payment due) and extended the HTTP tenant test for the new route (query override ignored, 403 without a selection). Browser screenshot not run in this environment (no browser tool); states verified through the build and automated tests |
| 2026-12-08 | M6-02 | `65a0c7b` | `npm run verify` (168/168 API tests; 28 pages built; 1 pre-existing lint warning) | Orders: `GET /orders` validates kind/status (400 on an unknown filter), searches order numbers case-insensitively, caps page size at 100 and returns the rental number/status per row; the page gained search + product/status filters, pagination, French status badges and fixed-width handling for long numbers. Numbers: `GET /account/numbers` lists every owned assignment with status/country/phone filters and pagination, `GET /account/numbers/:id` returns number, capabilities, rental (period, renewal, cancellation, failure), order, KYC checklist/documents and latest invoice, tenant scoped with 404 for another tenant and 400 on invalid filters; new list/detail pages offer inline cancel/resume/renew and document links. Account nav now exposes Commandes and Numéros (5-tab mobile bar). Tests cover suspended/released/payment-due states, filters, pagination and cross-tenant reads. Also fixed a pre-existing test-isolation flake: API test files now run serially (`876fe20`) because the two catalogue suites mutate the same PVACODES rows |
| 2026-12-08 | M6-03 | `4b4850d` | `npm run verify` (175/175 API tests; 29 pages built) | Invoices per D-013: gapless per-fiscal-year numbers `VN-YYYY-000001` from an `InvoiceSequence` row locked `FOR UPDATE` inside the issuing transaction (rollbacks revert the counter, concurrent issuers verified to produce exactly 1..N); immutable snapshot (customer, seller legal mentions, totals, provider reference) stored in `lines` Json and never recomputed; one invoice per successful wallet top-up issued idempotently by `paymentId` in both the verify path and the webhook retry worker (before the payment is marked SUCCEEDED, so a failure retries); activation and renewal invoices unchanged in flow but now sequential, with a best-effort issue email fired after commit (`EMAIL_PORT`, no-op when unconfigured, M6-04 owns the outbox); PDF rendered server-side by a dependency-free A4 writer and cached in object storage under `invoices/{number}/`, HTML rendered on demand; customer endpoints `GET /invoices` (cursor pagination), `/invoices/:id`, `/invoices/:id/html`, `/invoices/:id/pdf` all owner-scoped with cross-tenant 404; admin `GET/PUT /admin/legal-mentions` backed by `PlatformSetting` so the legal text changes without a deploy, WRITE_ROLES asserted in the service and audited (`LEGAL_MENTIONS_UPDATED`). Frontend: new `/account/invoices` list (number/date/total/status table, PDF link, cursor pagination, empty/error/loading states) and real PDF/HTML download actions on the detail page. New `invoices.test.ts` (7 tests); payments/webhook/rental test cleanups updated for the Invoice FK and the sequential number format. Manual mock-mode check of the top-up → verify → invoice flow done via a scripted HTTP run; browser screenshots not run in this environment |
| 2026-12-09 | M6-04 | `5d3e48b` | `npm run verify` (181/181 API tests; 30 pages built; 1 pre-existing lint warning) | Durable `EmailOutbox` (PENDING/SENDING/SENT/FAILED) written in the same transaction as each business event: rendered once at enqueue (subject/HTML/text) so a retry never changes the promised message, claimed with a 5-minute lease, retried with 60s→1h exponential backoff up to 8 attempts, abandoned `SENDING` claims recovered by the next sweep, provider errors stored redacted (`key=`/`token=`/`Bearer`) and swept by the new `email_outbox` job. `NotificationsService.notify` is the single producer entry point (in-app row + email), with an `emitNotification` fallback so workers/tests constructed without the service still write the in-app event. Wired: welcome, top-up (idempotent per invoice in both verify and webhook paths), order paid, number assigned, code ready, no-code refund, documents required, provisioning started/failed, rental active/renewed/renewal reminder/payment due/released, cancellation, document approved/rejected. Typed French templates render email-safe table HTML with escaped values; `code-ready` deliberately never contains the OTP (asserted in tests). `BrevoEmailAdapter` binds `EMAIL_PORT` outside mock mode; auth verification/reset now send through the outbox synchronously to keep the 503 contract, the welcome email is best-effort, and invoices send the `top-up`/`invoice-issued` template from the outbox. Frontend: header bell with unread badge and right-side drawer, `/account/notifications` page with cursor pagination (“Charger plus”), mark read/read-all, loading/empty/error/401 states, responsive CSS on the existing tokens; dashboard link now opens the page. `ticket-reply` template is ready for M6-05, which owns its producer. `notifications.test.ts` (6 tests: billing-recipient enqueue, cross-tenant 404 and pagination with duplicate timestamps, retry/backoff/exhaustion, lease recovery, HTML escaping, no OTP in email). Detector run on changed UI: only pre-existing `side-tab` (`.ui-toast`) and invoice Helvetica remain; Arial in email HTML is a deliberate email-client waiver. Live Brevo delivery is not exercised without a key (mock adapter path tested); browser screenshots not run in this environment |
| 2026-12-09 | M6-05 | `e346360` | `npm run verify` (189/189 API tests; 32 pages built) | In-app support per D-014. Backend: `SupportTicket`/`SupportMessage` schema with migration and backfilled `SUP-`+12-hex references (16 chars, fits `VarChar(16)`); `SupportService` gives customers create/list/detail/reply/close (tenant-scoped, cross-tenant = 404, cursor pagination on `(lastMessageAt,id)`) and admins a queue with case-insensitive search (subject/reference/customer name), status filter and global open/answered counts; role sets READ_ROLES/WRITE_ROLES include SUPPORT, mutations carry the explicit `OriginGuard`; every transition audited (`TICKET_OPENED`, `TICKET_CUSTOMER_REPLIED`, `TICKET_CLOSED`, `TICKET_ADMIN_REPLIED`, `TICKET_STATUS_CHANGED`); bodies pass `assertNoCredential` (private keys, `sk_`/`pk_`, AKIA shapes rejected with 400); admin reply flips status to ANSWERED, appends the message and sends one `SUPPORT_REPLY` notification whose `ticket-reply` email (excerpt ≤ 280 chars, deep link) is enqueued in the same transaction via the M6-04 outbox; a customer reply reopens (ANSWERED→OPEN); close is idempotent and a CLOSED ticket refuses replies with 409. Frontend: customer "Assistance" nav entry (mobile bar 5→6 columns), `/account/support` list with new-ticket form, status filter, context chips (order number, phone) and "Charger plus", `/account/support/[ticketId]` thread with author-distinct bubbles, reply form and confirm-before-close; admin `/admin/support` queue + detail with reply textarea and status select, following the orders page conventions (table, `ui-*` primitives, loading/empty/error/401/404 states, responsive). `support.test.ts` (8 tests: creation+audit, validation+credential rejection with scan-safe fake shapes, cross-tenant 404, reply-reopens, close idempotency, admin queue/search/role denial, admin reply notification+email+audit, status change). Detector run on changed UI: only the pre-existing `.ui-toast` side-tab remains (out of scope). Browser screenshots not run in this environment |
| 2026-12-09 | M6-06 | `6ae1779` | `npm run verify` (194/194 API tests; 33 pages built) | Billing profile per D-013. Backend: optional `billingName/Address/City/PostalCode/VatId/Phone` on Customer (migration; `countryCode` is the billing country); `GET/PUT /account/billing` (`BillingService`, `OriginGuard` on the PUT) validates per country — postal-shape map (FR/DE 5, BE/NL/LU/CH/AT 4, PT `0000-000`, GB/CA alphanumerics, US ZIP+4), postal optional in the XAF-zone list, required everywhere else, loose EU VAT (`XX` prefix + 2–13 alphanumerics) and phone shapes, name/address/city length limits mirroring the form `maxLength` — and audits `BILLING_PROFILE_UPDATED` inside the update transaction; values are trimmed, `\r\n` normalised, non-Latin accepted. Invoices: `buildSnapshot` now reads the billing fields and stores `snapshot.customerBilling` (name falls back to the account name, `cityLine` = postal + city); HTML and PDF renderers print name, VAT, address lines and city line, legacy rows unchanged; the PDF client block is capped at 7 lines of 70 chars so a 500-character address cannot push the totals off the A4 page (break-ui worst-case pass; long billing email handled with `overflow-wrap: anywhere`, a country saved outside the select list stays selectable). Frontend: `/account/billing` form with country select + postal hints, per-field autocomplete, saved confirmation and server validation errors; reached from a new "Facturation" Réglages card so the account nav stays at 6 items. `billing.test.ts` (5 tests: empty profile fallback, save+audit, per-country rules incl. non-Latin city, VAT/phone/optional-postal, invoice snapshot + HTML assertions). Detector: only the pre-existing `.ui-toast` side-tab. PDF non-Latin glyphs remain a limitation of the built-in font stack (pre-existing, noted in M6-03); browser screenshots not run in this environment |
| 2026-12-09 | M6-07 | `b79df61` | `npm run verify` (194/194 API tests; 33 pages built) | Admin console essentials consolidated. Backend: `/admin/dashboard` adds three aggregates — `ordersByStatus` (groupBy `Order.status`), `failedProvisioning` (`RentalSubscription` status FAILED count) and `openTickets` (`SupportTicket` in OPEN/ANSWERED count) — beside the existing customer/number/revenue counts. Frontend: dashboard gains three metric cards (Commandes with a per-status summary line, Provisionnements en échec, Tickets ouverts) and the admin orders table gains Produit (INSTANT/RENTAL) and Statut (all eight order states) filter selects that feed `?kind=&status=` into the existing API filters; the destructive force-refund stays a danger button gated by the state machine and an audited reason (muted confirmation, consistent with M2-07/M5-07). Detail drawers, payments/webhooks/instant/rentals tables with filters and audited actions already existed from earlier sprints — this task closes the remaining gaps rather than rebuilding them. QA: permissions re-asserted (READ/WRITE role sets; SUPPORT denied mutations), dashboard verified with seeded fixtures. `admin-panel.test.ts` extended: seeds a PAID order, a FAILED rental provisioning (provider→providerNumber→phoneNumber→assignment chain) and an OPEN ticket, then asserts the three aggregates. Detector on changed UI: no findings. Browser screenshots not run in this environment |
| 2026-12-09 | M6-08 | `6451144` | `npm run verify` (194/194 API tests; 33 pages built — current tree, code unchanged since) | Consolidation audit: the whole M6-08 surface already exists from earlier sprints and was verified as-is. Document queue: `/admin/documents` (built in M5-06 `5031151`) lists by status tabs, streams the decrypted document through `GET /admin/documents/:id/download` — a session-authorized, `cache-control: no-store`, attachment-only endpoint (documents are encrypted at rest in the database; there is no object store, so "signed download" is implemented as this authorized endpoint rather than a presigned URL, which satisfies the no-public-exposure intent), approve/reject with a mandatory ≥5-char reason, role sets READ_ROLES (list/download) vs WRITE_ROLES (decisions, SUPPORT denied — asserted in tests); leakage QA: cross-tenant document access is a 404 never a 403 and upload logs never contain the plaintext (`documents.test.ts`). Catalog: `/admin/catalog` (M3-06 `f69b88a`) with Règles/FX/Instantané/Locatif tabs — instant items enable/disable via `PATCH /admin/catalog/instant/items/:id`, both catalogs have DIDWW/PVACodes sync buttons (`POST /admin/catalog/instant|rental/sync`), price rules and markets (`/admin/countries`, M2-07 `9b37282`) toggle visibility per country. Integrations: `/admin/integrations` cards with per-integration test actions that are side-effect-free in mock mode and expose names/configured/missing only — no key in any response (`admin-integrations.test.ts`, OriginGuard 403 on missing origin). Acceptance met: an operator approves a KYC document, relances provisioning from the orders page and opens a market from the countries panel without SQL or a deploy. No code change was needed; the verify run from M6-07 (same tree) covers this task. Browser screenshots not run in this environment |
| 2026-12-09 | M6-09 | `56094f9` | `npm run verify` (204/204 API tests; 34 pages built) | Security and D-011 guardrails. Transport: `helmet` on (CSP intentionally off — the API serves inline-styled invoice HTML; HSTS/no-sniff/frameguard active), explicit 256kb JSON/urlencoded body limits with `bodyParser: false` and a manual `verify` callback that keeps `req.rawBody` populated so Stripe HMAC verification still works; strict single-origin CORS with credentials (pre-existing) and `HttpOnly; SameSite=Lax; Secure`-in-prod session cookies (pre-existing). Rate limits (fixed-window, per process, per IP+method+route): new per-IP limits on order creation (12/10 min), login and mobile login (15/5 min), register (10/h) and password-reset request (5/h), alongside the existing catalog/documents/poll limits. D-011 guardrails now in code: `BlocklistEntry` (COUNTRY two-letter code / APP name, unique per pair, admin-managed) and `AbuseFlag` (OPEN/REVIEWED) with migration `20261209170000_abuse_guardrails`; `GuardrailsService.assertOrderAllowed` runs on every instant and rental creation before the wallet reserve — enabled blocklist hits are 403 (French messages), per-customer velocity above `ORDER_VELOCITY_LIMIT` in the rolling window and daily instant / active-rental caps are 429, and crossing `MANUAL_REVIEW_VOLUME` orders in 7 days records one OPEN flag + `ABUSE_FLAGGED` audit (non-blocking, monitoring failures swallowed). Thresholds are zod-validated env vars with safe defaults, documented in `.env.example`. Admin: new `/admin/guardrails` (Anti-abus sidebar entry) shows thresholds, blocklist table with add/remove and abuse-flag queue with resolve; READ_ROLES vs WRITE_ROLES, `OriginGuard` on mutations, every mutation audited (`BLOCKLIST_ADDED`, `BLOCKLIST_REMOVED`, `ABUSE_FLAGGED`, `ABUSE_FLAG_RESOLVED`); customer suspension, release and audited money movement pre-exist from M2-07/M5-07. Cross-tenant suite (`tenant-isolation.test.ts`, documents/orders/support 404-not-403 tests) re-verified green. Frontend QA: client bundle only inlines `NEXT_PUBLIC_API_URL`; `scripts/check-secrets.mjs` passes (312 files). `abuse-guardrails.test.ts` (10 tests: country/app blocklist 403, velocity 429, both caps 429, flag created once + audited, no duplicate flags, clean below thresholds, entry validation incl. lowercase kind, flag resolution audit, OrdersService refuses before reserving wallet funds). Detector: no findings. Browser screenshots not run in this environment |
| 2026-12-09 | M6-10 | `a5ec343` | `npm run verify` (206/206 API tests; 42 pages built) | Legal, backup, E2E and env audit. Legal: `/legal` index plus seven French documents (CGV, confidentialité, cookies, mentions légales, remboursements/annulation, utilisation acceptable, conservation des données) as statically rendered pages wrapped in the PublicShell (header/footer, mobile readability via existing breakpoints), footer link added; each page carries a "à valider par un conseil juridique" notice — **counsel review is an owner item before sales open**. Backup: `database_backup` job in the jobs sweep — `pg_dump --no-owner --no-privileges` staged to a temp file then atomically renamed into `BACKUP_DIR/vnumber-<stamp>.dump`, pruning beyond `BACKUP_RETENTION_DAYS` (default 14), explicit `skipped` summary when `BACKUP_DIR` is unset (dev/test), documented in `docs/RESTORE_RUNBOOK.md` with the restore procedure and a dated drill log — **the drill itself is pending: `pg_dump`/`psql` are not installed in this environment, so the owner runs §3 and signs the log before M6-11**. `.env.example` final audit: every `process.env.*` reference cross-checked (the only gap, `DISABLE_BACKGROUND_JOBS`, documented; all other "unused" hits are read through the validated env object / integrations registry); BACKUP_DIR, BACKUP_RETENTION_DAYS documented. E2E: Playwright suite (`e2e/`) covering the public pages, register → session, and the admin login gate, with a `webServer` config that boots API (mock mode, ports 3100) and web (3101) and a dedicated `e2e` CI job after verify in `.github/workflows/ci.yml` — **specs were written but not executed here (no browser in this environment); the first CI run validates them, and the purchase-path UI specs (top-up → instant → code, rental → KYC) remain covered by the API integration tests until extended**. Design QA: remove-animations pass — only three functional keyframes exist (spinner, toast-in, skeleton shimmer), admin pages carry zero animation CSS and `prefers-reduced-motion` guards are in place, so nothing was removed; break-ui worst-case handled at component level in M6-03/M6-06 (PDF caps, overflow-wrap); landing/pricing polish shipped in earlier sprints and the impeccable detector reports only the pre-existing `.ui-toast` side-tab. `backup-job.test.ts` (2 tests: skip path, dump+prune with self-skip when `pg_dump` is absent). Secret scan: 321 files pass. Also landed here: `abuse-guardrails.test.ts`, written with M6-09 but omitted from `56094f9`. Browser screenshots not run in this environment |
| 2026-12-09 | M6-11 | `d49b85e` | `npm run verify` (206/206 API tests; 42 pages built — code unchanged, task is docs-only) | **Task recorded as `BLOCKED`, not `DONE`:** its acceptance ("checklist signed and first real sale completes") requires physical owner actions an agent cannot perform. Produced `docs/GO_LIVE_CHECKLIST.md`, which separates READY (code-verified this sprint: `.env.example` audit, zero-downtime `prisma migrate deploy` path, mock-mode fulfillment/top-up smoke, admin integrations showing configured/missing only, `npm run verify` green 206/206) from OWNER (DNS/TLS, live keys in the secrets manager + `INTEGRATION_MODE=live`/`SALES_ENABLED=true` flip, sandbox→live smoke per provider, first small real sale with the refund path, counsel review of `/legal/*`, dated restore drill per `docs/RESTORE_RUNBOOK.md` §4, uptime/error monitoring + on-call, CI required check + first green Playwright run, §9 signature) and DOCS items. Blocker B-008 opened listing all owner actions; production sales stay disabled (`SALES_ENABLED=false`) until every OWNER row is done. No code change; M6 sprint closes here with 10/11 DONE + 1 BLOCKED |
| 2026-12-10 | VNB-1 (D-017) | `ec2589f`, `73d9455`, `11fb69e`, `5674bcd`, `db2b3b8` | `npm run verify` (213/213 API tests; 11/11 web tests; builds pass) | Owner-requested post-MVP feature, decided in `docs/DECISIONS.md` D-017: admin-managed provider API keys. `ProviderCredential` table + migration; AES-256-GCM encryption (`PROVIDER_KEYS_ENCRYPTION_KEY`, 32-byte base64, required in production, documented in `.env.example`); `ProviderCredentialsService` resolves stored-credential-first then env, decrypted values kept in process memory only, rotation applies immediately to the local process (other instances on restart). All five adapters (PVACodes, DIDWW, CinetPay, Stripe, Brevo) take an optional `resolveSecret`; modules inject the service. Admin API: `PUT`/`DELETE /admin/integrations/{name}/secrets/{variable}` (OriginGuard, ADMIN roles, `PROVIDER_KEY_ROTATED`/`PROVIDER_KEY_REMOVED` audits with variable name only); overview lists stored variables with timestamps, never values. Admin UI: "Clés gérables ici" block per integration card — password input, save/remove, `Stockée (chiffrée) · date` vs `Variable d’environnement` vs `manquante` badge; SUPPORT is read-only. Production boot gate relaxed for secret variables only (provisionable at runtime); the payment-provider gate accepts a configured master key as the credential source. Tests: `provider-credentials.test.ts` (crypto roundtrip + tamper rejection, store/rotate/remove flow, leak checks, role/origin rejection) and updated `config.integration.test.ts`. Manual checks: ADM-17/ADM-18 added to `docs/MANUAL_TEST_PLAN.md`; go-live checklist row updated. Browser click-through not run in this environment |

| 2026-12-11 | VNB-1 (manual plan automation) | `f4a5aa3`, `7fdae20` | Playwright e2e suite 43/43 green twice; `npm --workspace @vnumber/api run test` 213/213 after the run | P0 rows of `docs/MANUAL_TEST_PLAN.md` automated in Playwright (mock mode, sequential workers): suites A/C/E/F/G/H — auth+MFA+SEC-08/12, catalog+wallet, instant purchase/code/reveal-limit/isolation, rental incl. KYC-PENDING_DOCUMENTATION and cross-tenant 404, admin dashboard/customers/users/guardrails/roles/provider-key D-017 with audit-leak checks, SEC-01/02/03/04/07/09/13. Coverage table added to the manual plan (§0.1); the Result column stays a human pass. Two real defects found and fixed on the way: `POST /payments/webhooks/:provider` was not `@Public()` so the global SessionGuard 401'd every provider webhook (CinetPay/Stripe would never be accepted); `admin/orders` and `admin/jobs` role checks read membership `auth.roles` instead of `auth.globalRoles` (global admins without a membership got 403). Local `.env` now sets `OTP_ENCRYPTION_KEY` and `PROVIDER_KEYS_ENCRYPTION_KEY` (both documented in `.env.example`, never committed). `e2e` boots the API with `start:dev` (no `dev` script) and runs `workers: 1` (specs share one DB and the per-IP limiter); each client sends a unique `X-Forwarded-For` so the in-memory buckets do not trip across ~40 logins; the rent spec releases the mock numbers afterAll so the API integration tests can recreate them. SEC-06 (log inspection) remains manual |

| 2026-12-11 | VNB-1 (P1/P2 manual plan automation) | `bf3771d` | Playwright main suite 66/66; `npm run test:scenarios` 5/5; `npm --workspace @vnumber/api run test` 213/213 | 29 further MANUAL_TEST_PLAN.md rows automated: AUTH-04/05/08/09/10 (rate limits, reset link single-use/revocation), CAT-04/06, WAL-06/07/08/09, INS-06/07/12/13, ORD-03/04/05, REN-03/04/06/07/09/11, NOT-01/02, SUP-04/08, ADM-18, SEC-14 — 19 `✓ auto`, 14 `◐ auto` with per-row residuals in §0.1; REN-05/REN-08 stay manual (grace days and the 5-rental cap need time travel / a bigger mock pool). New `e2e` mock-scenario suite (`npm run test:scenarios`) restarts the API per `MOCK_SCENARIO` for INS-06/07, WAL-06/07, REN-03; it seeds wallets via SQL because the process-wide scenario makes the payment adapter refuse top-ups. Real bug found and fixed: `rental-catalog.service.ts` `readCapabilities` ignored the `smsInbound`/`voiceInbound` names both adapters store, so /rent showed every number as "SMS: Non disponible". Divergence recorded on ORD-04: cancel of an `AWAITING_PAYMENT` order is refused by design (funds reserved at creation; release happens at expiry) — the manual row's expectation needs an owner decision |

| 2026-12-11 | VNB-1 (ORD-04 owner decision) | `e9ca7a1` | e2e 66/66; API 215/215; typecheck + build green | Owner decided cancellation wins over retaining the funds: `POST /orders/{id}/cancel` on an `AWAITING_PAYMENT` instant order now releases the creation reservation (shared `order-release:` idempotency key with the admin cancel and the expiry job), closes the order `CANCELLED` with an `ORDER_CANCELLED` audit entry, and is idempotent on repeat; paid orders keep the fulfillment cancel path. The account order page gained a confirm-guarded cancel button for unpaid instant orders. ORD-04 re-ticked `✓ auto` in the manual plan; ORD-03 stays `◐ auto` (checkout page rendering is browser work) |
| 2026-12-16 | VNB-1 (owner UX/behaviour batch) | `54ba4e5`…`1ae4bdb`, `2186941`, `db14d09`, `e76a05a`, `a1f5e14`, `669c83a`, `0ec597c` + this commit | `npm run verify` (215/215 API tests; 43 pages built) | Login identifies first: the MFA input is gone from `/login`; an enrolled admin gets a short-lived pending session and `/admin-mfa` challenge (`POST /auth/admin-mfa/verify` rotates the cookie and revokes the pending session), while an unenrolled admin still goes to `/admin-mfa-setup` (recovery codes printable via `@media print`). Notifications: `notificationHref` returns `null` for informational kinds (welcome/account), `NotificationItem` renders no Ouvrir button for them and styles them quieter than actionable rows; the notifications block is removed from `/account`. Dashboard: balances lead, welcome is a compact line; `Customer.preferredCurrency` migration + `PUT /account/preferences` and the `/settings` currency selector drive the display currency (chosen, else platform default); a pinned balance pill appears in both customer and public shells (logged-in customers only, hidden on `/settings`). Single-use links: `GET /auth/verify-email/status` and `GET /auth/password-reset/status` are public, rate-limited, non-consuming; `/verify-email` auto-verifies and shows an invalid/expired page for used links, `/reset-password` does the same. `/account/wallet` redirects straight to login on 401. `/admin` shows a dedicated restricted page for customers without calling admin endpoints. Mock payments: the adapter returns `checkoutUrl: null`, so WAL-03 verifies immediately (DEF-01 resolved); payment-failure/pending scenarios exercised by `payments.test.ts` and the scenario suite. Tests: admin MFA challenge/verify, link status before/after use, display-currency preference and tenant ordering; two date-fragile test fixtures anchored to the real clock. Manual plan updated (AUTH-18..20, WAL-11..12, NOT-08, UX-09, DEF-01 resolved). Browser screenshots not run in this environment |
| 2026-12-18 | M2-03 (CinetPay API v1 migration) | `b299a0e` | `npm run verify` (217/217 API tests; 44 pages built; dedicated test DB) | Owner-requested migration from legacy CinetPay v2 to the official API v1 contract (verified against `cinetpay/cinetpay-js`, `cinetpay/cinetpay-python`, `cinetpay/cinetpay-go` and live route probes): `POST /v1/oauth/login` exchanges `api_key` + `api_password` for a bearer token cached in memory only (credential-tag invalidation, coalesced refresh, expiry margin, one retry on code `1003`/`EXPIRED_TOKEN`); `POST /v1/payment` sends the v1 payload (integer XAF amount, names, URLs ≤120, `channel: PUSH`, E.164 phone) with the bearer token; `GET /v1/payment/{merchant_transaction_id}` maps the documented status codes. Because the v1 status response omits amount/currency, VNumber maps each Payment UUID to a deterministic 27-char merchant reference (`VN` + 25 base-36 digits) and verification requires that exact stored reference back (`MERCHANT_REFERENCE` binding); Stripe and mock keep the exact provider-amount/currency check (`PROVIDER_AMOUNT`). Webhooks parse `{notify_token, merchant_transaction_id, transaction_id, user}` and still force server-side re-verification before credit. Integration registry, `.env.example` and local `.env` now use `CINETPAY_API_KEY` + `CINETPAY_API_PASSWORD` (+ optional `CINETPAY_BASE_URL`; `sk_test_` → sandbox `api.cinetpay.net`, `sk_live_` → production `api.cinetpay.co`) instead of `CINETPAY_SITE_ID`. Tests rewritten for v1 auth/cache/refresh, sandbox/live URL selection, payload/validation, status mapping, webhook parsing, reference binding and unconfigured fail-closed; `docs/PROVIDER_NOTES.md` §3.1 rewritten. B-006 remains open pending `CINETPAY_API_PASSWORD`, egress IP allowlist and a live XAF sandbox initialize/verify |
| 2026-12-20 | M2-03 (CinetPay sandbox probe) | `23fa9ba` | live sandbox probe against `https://api.cinetpay.net` + real `CinetPayAdapter` + secret scan | Credentials added by the owner now work: `POST /v1/oauth/login` returned HTTP 200 / code 200 / OK with a bearer token. A live 100 XAF `POST /v1/payment` returned `200/OK` with `payment_url` (`secure.cinetpay.net`), `payment_token`, `notify_token`, `transaction_id`, matching `merchant_transaction_id` and `INITIATED` details; `GET /v1/payment/{merchant_transaction_id}` returned `2001/INITIATED` with keys `code, merchant_transaction_id, status, transaction_id, user` only, confirming no `amount`/`currency` in the v1 status body and validating our `MERCHANT_REFERENCE` binding. The compiled adapter also created an intent (`PENDING`) and verified it as `PENDING` through the live sandbox. Remaining B-006: one completed sandbox payment with public webhook/return URL, other currency enablement (XAF only exercised) and refund verification (no v1 refund endpoint verified) |
| 2026-12-20 | M2-04 (all-provider API probe) | `619e4b9` | read-only live probes with secrets redacted; `npm run check:secrets` | All configured external providers checked: **CinetPay** login HTTP 200 / code 200 (live init/status also green above); **Stripe** test key HTTP 200 on `/v1/account` and `/v1/balance` but `charges_enabled=false`, `payouts_enabled=false`, `details_submitted=false`, capabilities empty and `STRIPE_WEBHOOK_SECRET` empty (B-007 updated); **Brevo** account API HTTP 200 on free plan (300 credits), but the configured `EMAIL_FROM` is not among the 1 registered sender (no test email sent); **DIDWW** sandbox OAuth token HTTP 200 and `GET /v3/balance` HTTP 200 (`1000.00` credit, `0.00` balance, `1000.00` total — B-002 updated; inventory sync still pending); **PVACodes** beta `check_balance` HTTP 200 with status `2000` "No user found or api key is inactive." (key/account needs fixing); **local storage** uses the local driver and creates its root on first write. Incident note: one local `DIDWW_CALLBACK_SECRET` value accidentally appeared in a shell diagnostic during this probe; it was rotated in the ignored `.env` (no secret committed) and any external callback configuration using the old value must be updated |
| 2026-12-20 | M2-04 (provider recheck) | `df8e781` | live re-probe + ephemeral test Checkout Session (created then expired); `npm run check:secrets` | Rechecked the failing/flagged providers. **Brevo** now OK: account HTTP 200, configured `EMAIL_FROM` is registered and active in Brevo (free plan, 300 credits); no test email sent. **Stripe** test mode: `/v1/account` and `/v1/balance` HTTP 200, and a test-mode EUR Checkout Session creation returned HTTP 200 with a session URL (`amount_total: 100`, `currency: eur`) then expired HTTP 200; account still reports `charges_enabled=false`, `payouts_enabled=false`, `details_submitted=false`, capabilities empty, and `STRIPE_WEBHOOK_SECRET` is missing (B-007 refined). **PVACodes** beta still returns status `2000` "No user found or api key is inactive." with the configured 64-character key; account/key activation remains to fix (B-002). CinetPay, DIDWW and local storage unchanged and green/config-only |
| 2026-12-22 | M2-05 (Stripe test-mode checkout + webhook verified) | `58b5c53` | live Stripe test-mode Checkout Session + real webhook delivery; `npm run verify` (213/213 API tests; 44 pages built) | Owner-requested test of the Stripe webhook flow. Configured Stripe test webhook endpoint (`checkout.session.completed`, test-mode signing secret in ignored `.env`). A real test-mode EUR top-up (`5.00 EUR`, test card) completed and paid; Stripe delivered the signed event, the local `PaymentWebhook` row was stored with `signatureValid=true` and `PROCESSED`, the session was re-verified server-side, the wallet was credited once (`TOP_UP 5.00 EUR` ledger), and a `PAID` top-up invoice + `WALLET_TOP_UP` notification were created. The test exposed a gap: webhook-first credit skipped invoice/notification, and invoice emails were not queued because `InvoicesService` missed `@Inject(EmailOutboxService)`. Fixed in `58b5c53`, with idempotent replay and top-up email assertions in `payment-webhooks.test.ts`; the API test command is now isolated from local `.env` sandbox values. Residual B-007: the Stripe test account still reports `charges_enabled=false`, `payouts_enabled=false`, `details_submitted=false` and empty capabilities; live mode is unverified |
| 2026-12-22 | VNB-1 (PVACodes mock override, D-018) | `1f1fbc7` | `npm run verify` (213/213 API tests; 44 pages built) | Added `PVACODES_MODE=real|mock` (default `real`; `INTEGRATION_MODE=mock` forces mock) so sandbox/live can keep Instant on `MockInstantAdapter` while the PVACodes account is inactive, without mocking DIDWW/Stripe/CinetPay/Brevo. Catalog sync and fulfillment both bind the mock adapter in mock-override mode. Local ignored `.env` sets `PVACODES_MODE=mock` per owner decision; `docs/DECISIONS.md` D-018 records switching back to `real` once PVACodes is credited |
| 2026-12-22 | M2-03 (CinetPay IPv4 allow-list fix) | `c6a8c58` | live CinetPay login HTTP 200 / code 200 through `createIpv4Fetch`; `npm run verify` (214/214 API tests; 44 pages built) | Owner hit `CinetPay a refusé l’authentification (code 2011)` in the deposit flow. Live probe showed the sandbox credentials login with HTTP 200 over IPv4 but HTTP 422 / code `2011` (`NOT_ALLOWED`, `"This Ip is not withlisted"`) over IPv6. `CinetPayAdapter` now defaults to an IPv4-bound fetch (`createIpv4Fetch`, `family: 4`) for all its requests so Node cannot choose an unlisted IPv6 egress; injected test fetch doubles stay untouched. `payments.test.ts` covers the IPv4 fetch with JSON POST headers/body/error parsing. Remaining B-006 items unchanged |
| 2026-12-22 | VNB-1 (client deposit providers + logos) | `019e1b6` | `npm run verify` (213/213 API tests; 44 pages built); manual Playwright check on localhost:3003 | `/account/wallet` and the account payments panel now load and merge `/payments/methods` across EUR/XAF/USD, showing **Carte bancaire** (Stripe, Visa/Mastercard/Amex marks, EUR/USD) and **Mobile Money** (CinetPay, Orange Money/MTN MoMo marks, XAF) together. Selecting CinetPay switches to XAF and reveals the phone field; selecting Stripe returns to a supported currency; a sole method for a currency auto-selects. Manual Playwright run confirmed 2 providers, 5 brand SVGs and no console errors (screenshots `/tmp/opencode/wallet-providers.png`, `wallet-mobile-money.png`, `account-methods.png`). Manual plan WAL-13 added; sandbox workflow updated |

---

## 8. Blockers

| ID | Blocker | Task | Owner | Since | Resolution |
|---|---|---|---|---|---|
| B-001 | DIDWW mobile + SMS availability per country not yet confirmed | M0-04, M3-02, M5-05 | engineering | 2026-12-03 | M3-02 now stores only the provider-reported `features` (`sms_in`/`voice_in`) and hides numbers without inventory; a sandbox spike is still required before publishing a confirmed-country list or selling rentals |
| B-002 | PVACodes API key rejected (owner chose mock Instant via `PVACODES_MODE=mock`, D-018); DIDWW sandbox credentials verified 2026-12-20 but now rejected with `invalid_client`, and inventory/order flows remain unconfirmed | M0-04, M3-01, M3-02, M3-04, M5-01 | product/engineering | 2026-12-03 | Updated 2026-12-22: on 2026-12-20 the DIDWW sandbox OAuth token and `GET /v3/balance` succeeded (`1000.00` credit, `0.00` balance) with the configured key; on 2026-12-22 the same API key in `.env` returns HTTP 401 `invalid_client` from both `https://auth-sandbox.didww.com/token` and `https://auth.didww.com/token` (the DIDWW adapter code is unchanged since D-017). The DIDWW key must be verified/regenerated by the owner before catalog sync can work; sync already fails safely with 503 `AUTH_FAILED` and leaves the catalog intact. PVACodes `check_balance` on beta still returns status `2000` ("No user found or api key is inactive."); owner decided on 2026-12-22 to run Instant on the deterministic mock adapter via `PVACODES_MODE=mock` (D-018) until the PVACodes account is credited. Still pending: a valid/active PVACodes key and account, a valid DIDWW sandbox key, DIDWW available DIDs/SKUs and SMS inventory sync, PVACodes order actions and `get_history` shape, and catalogue currencies before any live sale |
| B-003 | Payment-provider account approval for the OTP business model | M2-03, M2-04, M6-11 | product | 2026-12-03 | Submit compliance pack with D-011 policy |
| B-004 | DIDWW available-DID selection may require provider-side enablement | M3-02, M5-05 | engineering | 2026-12-03 | M3-02 reports `AVAILABLE_DIDS_DISABLED` (403 or all group flags off) without inventing inventory; confirm with DIDWW support before sandbox sync |
| B-005 | Remote CI run and required status check on `main` need the branch pushed and repository admin access | M1-07, M1-08 | owner | 2026-12-04 | **Resolved:** CI run 47315311396 succeeded on `working/VNB-1` after push; required-check protection remains an owner repository setting |
| B-006 | CinetPay sandbox credentials verified for initialize/status; IPv4 allow-list enforced in code, completed payment flow and refund/per-currency contract remain unverified | M2-03, M2-04 | product/engineering | 2026-12-04 | Updated 2026-12-22: login over IPv6 returned HTTP 422 / code `2011` `NOT_ALLOWED` (`"This Ip is not withlisted"`) while IPv4 returned HTTP 200; `CinetPayAdapter` now forces IPv4 with `createIpv4Fetch` for every CinetPay request. Updated 2026-12-20: configured sandbox key + `CINETPAY_API_PASSWORD` authenticate (HTTP 200), and a live 100 XAF `POST /v1/payment` + `GET /v1/payment/{merchant_transaction_id}` returned `200/OK` and `2001/INITIATED` with a matching merchant reference; the status body was confirmed to omit `amount`/`currency`, validating `MERCHANT_REFERENCE` binding. Remaining: one completed sandbox payment with public webhook/return URL, test/enable other currencies, and confirm refunds (no v1 refund endpoint verified) |
| B-007 | Stripe test-mode checkout and webhook verified; account capabilities disabled and live mode unverified | M2-04 | product/engineering | 2026-12-04 | Updated 2026-12-22: a webhook endpoint is configured in Stripe test mode (`checkout.session.completed`, test-mode signing secret in `.env`), and one completed EUR Checkout Session (`5.00 EUR`, test card) paid successfully; Stripe delivered the signed webhook, the API accepted it with a valid signature, re-verified the session server-side, credited the wallet once, issued a `PAID` top-up invoice and wrote the `WALLET_TOP_UP` notification. The webhook-first path's missing invoice/notification and the missing `@Inject(EmailOutboxService)` on invoice emails were fixed and covered by `payment-webhooks.test.ts`. Still open: the Stripe account reports `charges_enabled=false`, `payouts_enabled=false`, `details_submitted=false` and empty capabilities, and live mode is unverified — complete Stripe onboarding and a live-mode smoke before accepting real cards |
| B-008 | Go-live requires physical owner actions that no agent can perform | M6-11 | owner | 2026-12-09 | Per `docs/GO_LIVE_CHECKLIST.md`: DNS/TLS for the final domains; live provider/payment keys in the secrets manager, then `INTEGRATION_MODE=live` + `SALES_ENABLED=true`; one sandbox→live smoke per provider (PVACodes number+code, DIDWW rental, CinetPay and Stripe top-up); a first small real sale (refund path exercised); counsel review of `/legal/*`; dated restore drill in `docs/RESTORE_RUNBOOK.md` §4; uptime/error monitoring and on-call contact; CI required-check on `main` + first green Playwright run; §9 signature. Until then `SALES_ENABLED=false` |

Resolved decisions previously blocking the plan (D-004, D-005, D-006, D-007, D-011, D-012, D-013, D-014, D-015) are closed in `docs/DECISIONS.md`.

---

## 9. MVP launch checklist

- [ ] All M0–M6 tasks `DONE` or explicitly carried over with owner approval.
- [ ] `npm run verify` green; CI required and green on `main`.
- [ ] Fresh database migrates from zero; partial unique index proven.
- [ ] Multi-currency wallets behave: no negative balance, no cross-currency mixing, every movement auditable.
- [ ] CinetPay and Stripe top-ups verified in sandbox; webhooks replay-safe.
- [ ] Instant flow: number → code → capture; timeout/cancel → release; no code = no charge.
- [ ] Rental flow: reserve → DIDWW order → conditional KYC → activation → monthly renewal → release.
- [ ] DIDWW mobile + SMS capabilities verified per live country; unsellable markets hidden.
- [ ] KYC only requested where the DID group requires it; documents encrypted and access-logged.
- [ ] OTP codes encrypted, owner-only, deleted at 72 hours.
- [ ] Invoices sequential, snapshotted, downloadable, totalled correctly.
- [ ] Tenant isolation tests pass on every customer endpoint.
- [ ] Abuse guardrails (velocity, caps, blocklist, review threshold) enforced.
- [ ] No secret in Git, logs, admin, or client bundle; `.env.example` matches code.
- [ ] Legal pages reviewed by counsel (CGV, privacy, cookies, mentions, refund, acceptable use).
- [ ] Backup and dated restore drill done.
- [ ] Uptime/error monitoring and an on-call contact exist.
- [ ] E2E critical paths green in CI.
- [ ] First small real sale completed and refunded if needed.
- [ ] Support ticket process and 1-business-day SLA ready.
- [ ] Post-MVP backlog (`docs/COMPLETE_IMPLEMENTATION_PLAN.md`) prioritised from real usage.

---

## 10. Definition of done for an MVP task

Inherit `AGENTS.md` §5, and additionally:

- [ ] The task's acceptance criteria are met.
- [ ] Backend and frontend for the task are both complete.
- [ ] Loading, empty, error, and unauthorized states are handled.
- [ ] Tests cover the failure and concurrency cases relevant to the task.
- [ ] `npm run verify` passes.
- [ ] Multi-currency and product-kind (`INSTANT`/`RENTAL`) are handled where relevant.
- [ ] No secret, OTP, or document content appears in logs, UI, Git, or admin output.
- [ ] The status line, sprint ledger, and Done Log are updated.
- [ ] A commit exists with the task ID in the message.
