# VNumber — Complete Implementation Plan (Post-MVP Roadmap)

> **Status:** `REFERENCE — post-MVP roadmap, not the current execution plan`
> **Version:** 2.0
> **Date:** 2026-12-03
> **Owner:** product owner
> **Execute instead:** `docs/MVP_PLAN.md` (55 tasks, sprints M0–M6)
> **Supersedes:** `PLAN_TACHES_VNUMBER.txt`, `processus_d_achat_d_un_num_ro_temporaire.md`
> **Read before every task:** `AGENTS.md` → `docs/MVP_PLAN.md` → this file → `docs/PROVIDER_NOTES.md` → `docs/DECISIONS.md`

> ⚠️ **This is the complete, post-MVP implementation roadmap — 91 tasks across S0–S10.**
> It is kept for architecture detail and for the backlog after launch. It is **not** the plan to execute first.
> The MVP execution plan is `docs/MVP_PLAN.md`. Do not start S0–S10 until the MVP launch checklist is signed.
> Where this document and the MVP plan differ, the MVP plan wins for scope and ordering; `docs/DECISIONS.md` wins for product rules.

This is the complete implementation roadmap for the dual-product VNumber platform:
- **VNumber Instant** — temporary OTP numbers (PVACodes).
- **VNumber Rent** — rented numbers (DIDWW).

Every task below includes backend, frontend, QA/acceptance, dependencies, skills, and a status line. Update the status line and the Done Log when a task is finished, then commit using `AGENTS.md` §6.

---

## 0. How to use this document

### 0.1 Status values

| Status | Meaning |
|---|---|
| `TODO` | Not started |
| `IN_PROGRESS` | Actively being worked |
| `BLOCKED` | Cannot proceed; see §12 |
| `REVIEW` | Implemented, waiting for human review |
| `DONE` | Acceptance met, verified, committed |

### 0.2 Task protocol

1. Read `AGENTS.md`, this file, `docs/PROVIDER_NOTES.md`, `docs/DECISIONS.md`.
2. Pick the next `TODO` task in the current sprint, in order, unless assigned otherwise.
3. Check `Depends on` and `Acceptance`.
4. Mark `IN_PROGRESS` with owner and date.
5. Load the listed skills.
6. Implement backend + frontend + tests.
7. Run verification (`npm run verify` once created).
8. Mark `DONE`, append to Done Log, record commit.
9. Commit with the task ID.

### 0.3 Sprint rule

Do not start Sprint N+1 until all Sprint N exit criteria are met, or the owner explicitly accepts the carry-over in the Done Log.

### 0.4 Parallel markers

Tasks marked `[P]` can run in parallel with other `[P]` tasks in the same sprint if their dependencies are done.

---

## 1. Product definition

### 1.1 VNumber Instant (PVACodes)

**Customer journey**
1. Choose a country and an app/service (WhatsApp, Telegram, TikTok, etc.).
2. See the real price and availability from PVACodes.
3. Sign in, top up the wallet if needed, and confirm.
4. The platform orders a number from PVACodes and shows it immediately with a countdown.
5. The customer enters the number in the target app.
6. The platform polls PVACodes for the code.
7. When the code arrives, it is shown once, stored encrypted, and the reserved wallet amount is captured.
8. If no code arrives before the timeout, or the customer cancels, the platform cancels at PVACodes and releases the reserved funds.

**Business rules**
- Pay/reserve before ordering from the provider.
- Capture only when a code is delivered.
- No code = no charge (release the reservation).
- One code per order. The number is not a long-term rental.
- Warn the customer that some apps refuse temporary numbers.
- Timeout is configurable per country/app, with a safe default.

### 1.2 VNumber Rent (DIDWW)

**Customer journey**
1. Choose a country and a number type (mobile preferred, then local/national where allowed).
2. See available numbers, capabilities (SMS inbound/outbound, voice), monthly price, setup fee, period, and required documents.
3. Sign in, upload KYC documents if required, and confirm.
4. The platform reserves the number locally and, where enabled, at DIDWW.
5. Payment reserves the funds.
6. The platform creates the DIDWW order, configures SMS routing, and activates the number.
7. The customer sees the number, capabilities, renewal date, and invoice in the account.
8. Renewal debits the wallet before the period ends; grace, suspension, and release follow the policy.
9. Cancellation releases the number at DIDWW at the end of the paid period.

**Business rules**
- Only show numbers whose type and capabilities are confirmed by DIDWW.
- Do not promise SMS if the DID group/account does not support it.
- KYC blocks activation when the DID group requires registration.
- Never release a number that is still paid.
- A provisioning failure is visible and retryable by an admin.

### 1.3 Shared capabilities

- Account, email verification, password reset, sessions, admin MFA.
- Wallet, top-ups, ledger, refunds.
- Unified orders, order timeline, invoices.
- Notifications (in-app + email).
- Support tickets.
- Admin console with orders, payments, rentals, instant orders, documents, integrations, audit.
- Audit log for every sensitive action.

---

## 2. Scope

### 2.1 In scope for launch

- Instant OTP flow end-to-end.
- Rental flow end-to-end.
- Wallet + top-up + payment webhooks.
- Invoices/receipts.
- KYC upload/validation for rentals.
- Renewal, grace, cancellation, release.
- Admin operations.
- Emails, notifications, support.
- Security, rate limits, audit, backups.
- Legal pages.

### 2.2 Out of scope until Phase 11

- Mobile app (React Native/Expo).
- SMS/voice **plans** and quotas (distinct from inbound SMS on a rented number).
- Outbound voice, call recording.
- eSIM, proxies.
- WhatsApp bot / AI assistant.
- Affiliate, promo codes, multi-user teams.
- Public partner API.
- Number portability.
- Live multi-currency FX conversion.

### 2.3 Legacy removal (explicitly in scope)

See §6. The legacy `backend/` and `frontend/` applications, Vonage adapter, SMS/voice plan code, SQLite/Nginx configuration, and unused dependencies are removed.

---

## 3. Target architecture

### 3.1 Processes

| Process | Path | Responsibility |
|---|---|---|
| API | `apps/api` (NestJS) | HTTP API, auth, catalog, orders, wallet, payments, webhooks, admin |
| Worker | `apps/api/src/worker.ts` (separate entrypoint) | Polling, expiry, renewals, reconciliation, emails, webhook retries |
| Web | `apps/web` (Next.js) | Public site, customer account, checkout, admin |
| PostgreSQL | managed/local | Source of truth |
| Redis | managed/local | BullMQ queues, rate limits, token cache (optional) |
| Object storage | local/S3 | KYC documents, invoice PDFs |

### 3.2 API modules

```
apps/api/src/
  config/            typed configuration + startup validation
  integrations/
    email/           EmailPort, BrevoAdapter, LogAdapter
    payments/        PaymentPort, CinetPayAdapter, StripeAdapter, MockAdapter
    instant/         InstantProviderPort, PvacodesAdapter, MockInstantAdapter
    rental/          RentalProviderPort, DidwwAdapter, MockRentalAdapter
    storage/         StoragePort, LocalAdapter, S3Adapter
    fx/              FxRatePort, ManualFxAdapter
  catalog/           instant + rental catalog, provider sync
  pricing/           price rules, margins, taxes, FX snapshots
  orders/            unified Order, state machine, timeline
  wallet/            Wallet, WalletLedger, reserve/capture/release
  payments/          payment intents, webhooks, reconciliation, refunds
  instant/           InstantOrder, provisioning, polling, code encryption
  rentals/           RentalSubscription, provisioning, renewal, release
  documents/         KYC upload, encryption, review
  invoices/          invoice generation, numbering, download
  notifications/     in-app + email outbox
  support/           tickets
  admin/             console endpoints
  jobs/              scheduler, queues, workers
  audit/             audit log service
  health/            health and readiness
```

### 3.3 Provider ports

| Port | Methods | Adapter |
|---|---|---|
| `InstantProviderPort` | `getCountries`, `getApps`, `getPrice`, `orderNumber`, `getCode`, `cancelOrder`, `getBalance` | `PvacodesAdapter`, `MockInstantAdapter` |
| `RentalProviderPort` | `getCountries`, `searchNumbers`, `reserveNumber`, `createOrder`, `getOrder`, `configureSms`, `releaseNumber`, `getBalance`, `verifyWebhook` | `DidwwAdapter`, `MockRentalAdapter` |
| `PaymentPort` | `createIntent`, `verifyPayment`, `refund`, `parseWebhook`, `verifySignature` | `CinetPayAdapter`, `StripeAdapter`, `MockPaymentAdapter` |
| `EmailPort` | `send` | `BrevoAdapter`, `LogAdapter` |
| `StoragePort` | `put`, `get`, `delete`, `signedUrl` | `LocalAdapter`, `S3Adapter` |
| `FxRatePort` | `getRate`, `snapshot` | `ManualFxAdapter` |

**Rule:** business services never call `fetch` to a provider directly. They call a port. Provider-specific errors are mapped to internal error codes.

### 3.4 Unified order model

One `Order` per purchase, with a `kind`:

```
Order
  id, orderNumber, customerId
  kind: INSTANT | RENTAL
  status: AWAITING_PAYMENT | PAID | PROVISIONING | FULFILLED | FAILED | CANCELLED | EXPIRED | REFUNDED
  currency, subtotal, tax, total
  provider, providerReference
  expiresAt, paidAt, fulfilledAt
  metadata (Json)
  items: OrderItem[]
  payment: Payment?
  instantOrder: InstantOrder?
  rental: RentalSubscription?
```

`OrderItem` snapshots the description, quantity, unit price, total, and provider cost at purchase time.

### 3.5 Data model changes

| Model | Change | Key fields |
|---|---|---|
| `Provider` | extend | `code` (`PVACODES`, `DIDWW`), `kind`, `enabled` |
| `ProviderAccount` | keep | `environment`, `secretRef`, `enabled` |
| `ProviderCatalogItem` | **new** | `providerId`, `countryName`, `appName`, `providerPrice`, `currency`, `enabled`, `lastSyncedAt` |
| `ProviderNumber` | keep/extend | `providerNumberId`, `providerSkuId`, `numberType`, `capabilities`, `monthlyCost`, `setupCost`, `currency`, `registrationRequired`, `availability` |
| `PhoneNumber` | keep | `phoneE164`, `type`, `capabilities`, `status` |
| `NumberAssignment` | keep + partial unique index | `phoneNumberId`, `customerId`, `status` |
| `Order` | **new** | see §3.4 |
| `OrderItem` | **new** | `orderId`, `kind`, `description`, `quantity`, `unitAmount`, `totalAmount`, `providerCost` |
| `InstantOrder` | **new** | `orderId`, `providerId`, `countryName`, `appName`, `providerOrderId`, `phoneE164`, `status`, `codeCiphertext`, `codeReceivedAt`, `timeoutAt`, `failureCode` |
| `RentalSubscription` | keep/extend | `providerOrderId`, `providerDidId`, `termMonths`, `periodStart`, `periodEnd`, `graceEndsAt`, `cancelAtPeriodEnd`, `releaseAt` |
| `Wallet` | **new** | `customerId` unique, `currency`, `available`, `reserved`, `version` |
| `WalletLedger` | **new** | `walletId`, `type`, `amount`, `availableAfter`, `reservedAfter`, `referenceType`, `referenceId`, `idempotencyKey` unique |
| `Payment` | **rename `Transaction`** | `orderId`, `walletId?`, `purpose` (`ORDER`, `TOP_UP`, `RENEWAL`), `provider`, `providerReference`, `status`, `amount`, `currency`, `method`, `failureCode`, `metadata` |
| `Invoice` | extend | `orderId`, `pdfKey`, `status`, `dueAt`, `paidAt`, `lines` |
| `CustomerDocument` | extend | `mimeType`, `sizeBytes`, `checksum`, `encryptionVersion`, `storageDriver` |
| `PaymentWebhook` | extend | `signatureValid`, `attempts`, `nextRetryAt`, `error` |
| `ProviderWebhook` | extend | same |
| `Notification` | keep | `customerId`, `type`, `payload`, `readAt` |
| `SupportTicket` | keep | status, messages |
| `AuditLog` | keep | actor, action, target, metadata, IP |

**Remove from schema (D-009):** `SmsPlan`, `VoicePlan`, `Subscription` (SMS/voice), `UsageRecord`, `Call`. Keep `SmsMessage` only if the rental SMS inbox is confirmed in S0-05; otherwise remove it too.

**Partial unique index** (raw SQL migration):
```sql
CREATE UNIQUE INDEX number_assignment_active_unique
ON "NumberAssignment" ("phoneNumberId")
WHERE status IN ('RESERVED','PENDING_PAYMENT','PENDING_DOCUMENTATION','ACTIVE','PAUSED','SUSPENDED');
```

### 3.6 State machines

**Order**
```
AWAITING_PAYMENT → PAID → PROVISIONING → FULFILLED
        │             │          │
        │             │          └→ FAILED (funds released)
        │             └→ CANCELLED (funds released)
        └→ EXPIRED
FULFILLED → REFUNDED (admin, post-capture)
```

**InstantOrder**
```
PENDING → NUMBER_ASSIGNED → CODE_RECEIVED
   │            │
   │            ├→ CANCELLED → funds released
   │            ├→ EXPIRED   → funds released
   │            └→ FAILED    → funds released
   └→ FAILED
```

**RentalSubscription**
```
PENDING_PAYMENT → PENDING_DOCUMENTATION → PROVISIONING → ACTIVE
        │                  │                 │
        │                  │                 └→ FAILED (funds released / admin retry)
        │                  └→ CANCELLED
        └→ EXPIRED
ACTIVE → PAST_DUE → SUSPENDED → RELEASED
ACTIVE → CANCEL_AT_PERIOD_END → CANCELLED → RELEASED
```

**WalletLedger**
```
TOP_UP | RESERVE | CAPTURE | RELEASE | REFUND | ADJUSTMENT
```
Every entry has a unique `idempotencyKey`. `available + reserved` must never go negative.

### 3.7 Money model

- Amounts stored as `Decimal(12,2)` with an ISO currency; never floats.
- Provider cost and retail price are snapshotted on the order.
- Retail price = provider cost + configured markup + fixed fee, rounded by rule, plus tax where applicable.
- The browser never sends a price. The server recalculates and rejects mismatches.
- Wallet:
  - `RESERVE`: `available -= amount`, `reserved += amount`.
  - `CAPTURE`: `reserved -= amount` (money leaves the wallet).
  - `RELEASE`: `reserved -= amount`, `available += amount`.
  - `TOP_UP`: `available += amount`.
  - `REFUND`: `available += amount` (or provider refund for top-ups, admin procedure).
- A wallet balance cannot go negative; enforce with a transaction and version check.

### 3.8 Security model

- Provider keys/tokens server-only; never in the browser, admin UI, logs, or Git.
- PVACodes key is in the query string → redact URLs in logs.
- DIDWW access tokens cached in memory, never persisted.
- OTP codes encrypted with AES-256-GCM (`OTP_ENCRYPTION_KEY`), shown only to the owner, retained per D-012.
- Documents encrypted (`DOCUMENT_ENCRYPTION_KEY`), private storage, authorized downloads only.
- Webhooks: raw body, signature verification, idempotent event IDs, replay-safe.
- Rate limits: auth, catalog, order creation, code polling, webhooks, document upload.
- Tenant isolation: `customerId` always from the session, never from the request body; composite FKs + tests.
- Audit every admin action and money movement.
- Secure cookies, strict CORS, origin guard on mutations, Helmet, body size limits.

### 3.9 Jobs

| Job | Frequency | Purpose |
|---|---|---|
| `instant-poll` | 5s per active order | Poll PVACodes `get_sms` with backoff |
| `instant-expire` | 30s | Cancel/expire timed-out instant orders, release funds |
| `order-expire` | 1 min | Expire unpaid orders and reservations |
| `rental-renew` | daily | Notify/charge renewals, grace, suspend |
| `rental-release` | daily | Release cancelled/expired rentals at DIDWW |
| `payment-reconcile` | 15 min | Compare local payments with provider status |
| `provider-balance` | 15 min | Alert on low PVACodes/DIDWW balance |
| `webhook-retry` | 1 min | Retry failed webhooks with backoff |
| `email-outbox` | 10s | Send transactional emails |
| `catalog-sync` | 6h | Refresh provider catalog and prices |
| `invoice-generate` | on demand | Generate invoice PDF/HTML |

MVP uses `QUEUE_DRIVER=inline`; production uses `bullmq` with Redis.

### 3.10 Observability

- Structured logs with `requestId`, `orderId`, `customerId` (hashed where needed), no secrets/codes.
- Metrics: orders by status, payment success rate, provider latency/errors, webhook failures, wallet balance, provider balance, job lag.
- Alerts: low provider balance, stuck provisioning > 10 min, payment mismatch, webhook dead-letter, error rate.
- `/api/v1/health` and `/api/v1/ready` (DB, Redis, provider config).

### 3.11 Design direction

The interface must make two different products obvious without making the site feel like two products stitched together.

**Brand and layout**
- One wordmark, one navigation, one account. A clear product switcher: **Instant** (one code, now) and **Rent** (a number you keep).
- Public pages are editorial and calm: a strong hero, a real product demo (not a fake number), three-step explanations, transparent pricing, trust/security notes, FAQ.
- Customer area is task-first: balance, active orders, active numbers, next action.
- Admin is dense and calm: tables, filters, status badges, detail drawers, no decorative motion.

**Visual system**
- Base: near-black/ivory neutrals with one electric accent; status colors reserved for state (success/warning/danger/info).
- Numerals and phone numbers use a tabular/mono treatment for scanability.
- Cards have equal edges and consistent spacing; no floating mockup cards inside cards.
- Real provider data only. Never present a sample number as available inventory.
- Dark mode is supported from the token layer, not by ad-hoc overrides.

**Motion**
- Motion explains state changes: number assigned, code arriving, payment confirmed, provisioning.
- 150–250 ms for UI transitions; longer only for deliberate storytelling.
- Respect `prefers-reduced-motion`; no infinite decorative animation.
- Use `animate`/`choreograph` for the code reveal and checkout state changes; use `remove-animations` if motion slows the admin.

**Copy**
- UI language: French by default, with a clean path to English later.
- Short, concrete, no hype. Say what happens, when, and what it costs.
- Always explain: temporary numbers are single-use; some apps refuse them; no code = no charge; rental renewal date and cancellation rules.

**Accessibility and mobile**
- Keyboard-complete, visible focus, contrast AA, semantic forms, error text tied to fields.
- 360px-first layouts; sticky checkout CTA; safe-area insets; no input zoom; tap targets ≥ 44px.
- Stress-test with `break-ui`: long app names, unbreakable emails, emoji, non-Latin, zero results, huge counts.

---

## 4. Provider summary

Full details in `docs/PROVIDER_NOTES.md`.

### PVACodes (Instant)
- Base: `https://beta.pvacodes.com/app/api.php`
- Auth: `?key=<API_KEY>` (server-side only).
- Actions: `check_balance`, `get_countries`, `get_apps`, `get_number`, `get_sms`, `cancel_number`, `get_history`.
- Charges only when a code arrives → wallet reserve/capture.
- Handle `429`/`2003` with backoff.

### DIDWW (Rent)
- Sandbox: `https://sandbox-api.didww.com/v3`, token `https://auth-sandbox.didww.com/token`.
- Production: `https://api.didww.com/v3`, token `https://auth.didww.com/token`.
- Auth: `POST /token` with `Api-Key`, then `Authorization: Bearer`; JSON:API.
- Coverage: `/v3/countries`, `/v3/did_groups?filter[number_type]=mobile`, `/v3/available_dids`, `/v3/did_reservations`.
- Inventory: `/v3/orders`, `/v3/dids`, `/v3/balance`, `/v3/sms_trunks`.
- Confirm mobile + SMS availability per country before showing it.

---

## 5. Sprint overview

| Sprint | Goal | Est. | Exit criteria |
|---|---|---|---|
| S0 | Governance, decisions, provider spike, repo truth | 3–5 d | Decisions approved; providers verified; legacy removal approved |
| S1 | Remove legacy, schema v2, config, design system, CI | 4–6 d | One app path; mock mode boots; UI primitives; CI green |
| S2 | Auth hardening, wallet, top-ups, payment webhooks | 5–7 d | Wallet ledger correct; top-up works in mock; webhook replay-safe |
| S3 | Dual catalog + pricing | 5–7 d | Instant and rental catalogs show verified data and server prices |
| S4 | Checkout, orders, payment, expiry | 6–8 d | Order created → paid/reserved → timeline; no double sale |
| S5 | Instant OTP fulfillment | 5–7 d | Number → code → capture; timeout → cancel → release |
| S6 | Rental fulfillment + KYC | 7–9 d | Reserve → order DIDWW → activate; KYC blocks when required |
| S7 | Account, invoices, notifications, support | 5–7 d | Customer can see orders, numbers, invoices, notifications, tickets |
| S8 | Admin console | 5–7 d | Admin can operate every order/payment/rental/document without SQL |
| S9 | Renewals, jobs, reconciliation, ops | 5–7 d | Renewal/release/reconcile run automatically; alerts work |
| S10 | Hardening, legal, launch | 5–7 d | Security/legal/backup/E2E complete; go-live checklist signed |

**Total:** ~55–75 developer-days for one full-stack developer; less with parallel `[P]` tasks.

---

## 6. Legacy removal inventory

Execute in S1, after porting reusable logic.

| Path / item | Action | Reason |
|---|---|---|
| `backend/` | Port CinetPay/email logic, then delete | Legacy Node/SQLite, rental returns 503 |
| `frontend/` | Delete | Legacy HTML/Nginx demo |
| `API_SETUP.md` | Delete | Documents the legacy API |
| Root `Dockerfile` | Inspect; delete if legacy-only | Keep `apps/api/Dockerfile` and `apps/web/Dockerfile` |
| `apps/mobile/` | Archive or delete | Out of scope until Phase 11 |
| `apps/api/src/providers/vonage-numbers.adapter.ts` | Delete | Replaced by DIDWW |
| `apps/api/src/providers/provider.types.ts` | Replace | New ports |
| `apps/api/src/catalog/` | Rewrite | Dual catalog |
| `apps/api/src/plans/` | Delete | SMS/voice plans out of scope |
| `apps/web/src/app/plans/` | Delete | Same |
| `apps/web/src/app/catalog/` | Rewrite | Dual catalog |
| `docs/architecture-and-roadmap.md` | Archive/replace | Outdated |
| `docs/telephony-provider-assessment.md` | Archive | Outdated |
| `PLAN_TACHES_VNUMBER.txt` | Move to `docs/archive/` | Superseded |
| `processus_d_achat_d_un_num_ro_temporaire.md` | Move to `docs/archive/` | Superseded |
| `.env.example` | Rewrite | Remove SQLite/Vonage; add new vars |
| `compose.yml` | Rewrite services | Remove legacy; add api/web/worker/postgres/redis |
| `package.json` | Update scripts/workspaces | Add verify, worker; no legacy |
| Prisma models `SmsPlan`, `VoicePlan`, `Subscription`, `UsageRecord`, `Call` | Delete | Out of scope (D-009) |
| `SmsMessage` | Keep only if rental SMS inbox approved | Otherwise delete |
| Dependencies | Prune unused; add zod, helmet, throttler, bullmq, ioredis, prom-client, pdf-lib, file-type | Keep the build lean |

**Do not delete** auth, admin, customer, prisma, health, or the existing audit/notification/support models.

---

## 7. Sprint plans

Each task has a status line. Update it in place.

---

## Sprint 0 — Governance, decisions, provider verification

> **Superseded for execution by `docs/MVP_PLAN.md` M0.** The governance, decision, repo-truth, bootstrap and provider-spike work is delivered by MVP tasks M0-01…M0-05. Keep this sprint as the historical/post-MVP formulation; do not duplicate it.

**Goal:** approve the product/architecture, verify both providers in sandbox, and make the plan the single source of truth.
**Duration:** 3–5 days.
**Skills:** `deep-research`, `docs`.

### S0-01 — Approve the plan and agent protocol
- **Backend:** none.
- **Frontend:** none.
- **Docs/QA:** finalize `AGENTS.md`, this plan, `docs/PROVIDER_NOTES.md`, `docs/DECISIONS.md`; get owner sign-off on scope, providers, wallet-first, legacy removal.
- **Acceptance:** owner approves the four documents; open decisions are listed with owners.
- **Depends on:** —
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S0-02 — Make the repository truthful
- **Backend:** none.
- **Frontend:** none.
- **Docs/QA:** remove README conflict markers; mark the old plan/process docs as superseded; update `docs/architecture-and-roadmap.md` to point to this plan; record the real state (no MVP0 code in this checkout).
- **Acceptance:** no `<<<<<<<`, `=======`, `>>>>>>>` in the repo; README has one clear entry point; no document claims a feature that does not exist.
- **Depends on:** S0-01
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S0-03 — Reproducible bootstrap and verification command
- **Backend:** make `prisma generate` runnable without a live database (or document the required `DATABASE_URL`); add `pretypecheck`; add `npm run verify` = typecheck + lint + test + build; add `.env.test.example`.
- **Frontend:** none.
- **QA:** verify from a clean clone: `npm ci`, `npm run verify` passes.
- **Acceptance:** a new developer can clone, configure `.env`, generate Prisma, and run `npm run verify` without guessing.
- **Depends on:** S0-01
- **Skill:** `opencode` (only if tooling/CI config is needed)
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S0-04 — Commercial decisions workshop
- **Backend:** none.
- **Frontend:** none.
- **Docs/QA:** resolve D-004 (currency/markets), D-005 (payment providers), D-006 (rental period), D-007 (KYC), D-011 (abuse), D-012 (retention), D-013 (invoices), D-014 (support), D-015 (hosting).
- **Acceptance:** every `OPEN` decision that blocks S2–S7 is `DECIDED` or explicitly deferred with a date.
- **Depends on:** S0-01
- **Skill:** `docs`, `deep-research`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S0-05 — Provider capability spike (sandbox)
- **Backend:** throwaway scripts or a `scripts/provider-spike/` folder; no production code. Verify PVACodes: API key, balance, countries, apps, `get_number`, `get_sms`, `cancel_number`, error codes, rate limits. Verify DIDWW: token, countries, `did_groups?filter[number_type]=mobile`, available DIDs, reservation, order, SMS trunk, callback, balance, cancel/release.
- **Frontend:** none.
- **QA:** record the exact request/response shapes, limits, and failures in `docs/PROVIDER_NOTES.md`; list countries where mobile + SMS are confirmed.
- **Acceptance:** both providers are callable from the sandbox; the plan is updated with confirmed capabilities and blockers; no secret is committed.
- **Depends on:** S0-04 (credentials available outside Git)
- **Skill:** `deep-research`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S0-06 — Architecture decision records
- **Backend:** none.
- **Frontend:** none.
- **Docs/QA:** write ADRs for: dual product, unified Order, wallet reserve/capture, provider ports, legacy removal, worker process, money precision, idempotency.
- **Acceptance:** each ADR has context, decision, consequences, alternatives.
- **Depends on:** S0-04, S0-05
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S0-07 — Threat model and abuse policy draft
- **Backend:** none.
- **Frontend:** none.
- **Docs/QA:** identify abuse paths (fake accounts, OTP farming, card fraud, document fraud, provider key leakage), propose velocity limits, blocked services/countries, manual review thresholds, incident response.
- **Acceptance:** security checklist and abuse policy draft ready for legal review; launch blockers recorded.
- **Depends on:** S0-04
- **Skill:** `deep-research`, `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S0-08 — Sprint 0 exit review
- **Backend:** none.
- **Frontend:** none.
- **QA:** confirm decisions, provider notes, plan approval, and no open blocker for S1.
- **Acceptance:** S1 can start; carry-overs are recorded.
- **Depends on:** S0-01…S0-07
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 0 exit criteria:** decisions approved, both providers verified (or blocked with a written reason), plan authoritative, no false claims in docs.

---

## Sprint 1 — Clean foundation, schema v2, design system

**Goal:** one application path, a clean schema, typed config, mock adapters, a design system, and green CI.
**Duration:** 4–6 days.
**Skills:** `impeccable`, `design-taste-frontend`, `emil-design-eng`, `mobile-native`, `opencode`.

### S1-01 — Remove legacy applications and deployment paths
- **Backend:** port reusable CinetPay/email logic into draft adapters; then delete `backend/`, `frontend/`, `API_SETUP.md`, root legacy Dockerfile; update `compose.yml`, `.gitignore`, `package.json`.
- **Frontend:** remove legacy links/references from README and web.
- **QA:** `npm run build`, `docker compose config`; no reference to SQLite/Nginx/port 8082.
- **Acceptance:** one documented deployment path; legacy code gone; no broken imports.
- **Depends on:** S0-08
- **Skill:** `opencode` (CI/Docker) + `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-02 — Remove Vonage and SMS/voice plan code
- **Backend:** delete `providers/vonage-numbers.adapter.ts`, `providers/provider.types.ts`, `plans/`; update `app.module.ts`; delete unused Prisma models (D-009).
- **Frontend:** delete `apps/web/src/app/plans/`; remove navigation links.
- **QA:** typecheck/build; no `VONAGE_`, `SmsPlan`, `VoicePlan`, `UsageRecord`, `Call` references.
- **Acceptance:** no dead module remains; auth/admin/customer still build.
- **Depends on:** S1-01
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-03 — Prisma schema v2 and migration
- **Backend:** add `Order`, `OrderItem`, `InstantOrder`, `Wallet`, `WalletLedger`; rename `Transaction` → `Payment`; extend `RentalSubscription`, `Invoice`, `CustomerDocument`, webhooks; add the partial unique index and check constraints; write the migration and seed.
- **Frontend:** none.
- **QA:** `prisma validate`, `migrate deploy` on a fresh PostgreSQL, `test:schema` updated; concurrency index test.
- **Acceptance:** fresh DB migrates cleanly; the partial unique index prevents double active assignment; no data loss in dev reset.
- **Depends on:** S1-02
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-04 — Typed config and integration status
- **Backend:** `config/configuration.ts` + `env.validation.ts` (zod); startup fails with missing **names** in production; `INTEGRATION_MODE=mock|sandbox|live`; `SALES_ENABLED`; `GET /admin/integrations/status`; safe `POST /admin/integrations/:name/test`.
- **Frontend:** admin Integrations cards (configured/missing/mode/test), never a secret.
- **QA:** mock mode boots without keys; production refuses missing critical vars; admin never returns a secret.
- **Acceptance:** a new operator sees exactly what to configure; no secret is exposed.
- **Depends on:** S1-03
- **Skill:** `impeccable` (admin UI), `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-05 — Design tokens and UI primitives `[P]`
- **Backend:** none.
- **Frontend:** Tailwind v4 tokens (color, type, spacing, radius, shadow, motion); primitives: Button, Input, Select, Textarea, Checkbox, Card, Badge, Dialog, Sheet, Tabs, Table, Toast, Skeleton, EmptyState, Stepper, Spinner, Tooltip.
- **QA:** keyboard/focus/contrast; reduced motion; light/dark; mobile 360px.
- **Acceptance:** a component gallery page shows every primitive in all states; no hard-coded ad-hoc styles in new pages.
- **Depends on:** S1-01
- **Skill:** `impeccable`, `emil-design-eng`, `mobile-native`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-06 — Public/customer/admin shells `[P]`
- **Backend:** none.
- **Frontend:** layouts and navigation for public, customer account, and admin; responsive header/sidebar; active states; auth-aware links; error/404/loading.
- **QA:** mobile + desktop; keyboard; no layout shift.
- **Acceptance:** every route has a consistent shell; the user always knows where they are.
- **Depends on:** S1-05
- **Skill:** `impeccable`, `mobile-native`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-07 — Mock adapters and fixtures
- **Backend:** `MockInstantAdapter`, `MockRentalAdapter`, `MockPaymentAdapter`, `LogEmailAdapter`, `LocalStorageAdapter`; fixture countries/apps/numbers; deterministic success/failure/timeout scenarios.
- **Frontend:** none.
- **QA:** mock mode runs the full future flow without any key.
- **Acceptance:** tests can force code success, timeout, provider error, payment failure, provisioning failure.
- **Depends on:** S1-04
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-08 — CI and quality gate
- **Backend:** CI workflow: PostgreSQL service, migrate, typecheck, lint, tests, build; secret scan.
- **Frontend:** build check; Playwright skeleton.
- **QA:** a failing typecheck/test blocks merge; no secret in CI logs.
- **Acceptance:** CI is required and green on `main`.
- **Depends on:** S1-01…S1-07
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S1-09 — Sprint 1 exit review
- **Backend/Frontend/QA:** confirm one app path, schema, config, mock mode, design system, CI.
- **Acceptance:** S2 can start.
- **Depends on:** S1-01…S1-08
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 1 exit criteria:** legacy removed; fresh DB migrates; mock mode boots; UI primitives and shells exist; CI green.

---

## Sprint 2 — Wallet, top-ups, payments

**Goal:** a trustworthy money core before any catalog/order work.
**Duration:** 5–7 days.
**Skills:** `impeccable`, `emil-design-eng`, `gestures`, `animate`.

### S2-01 — Auth/customer guard hardening
- **Backend:** confirm session guard, active customer selection, tenant-scoped repositories, origin guard on mutations; add tests for cross-customer access.
- **Frontend:** auth-aware navigation; redirect to login with return URL; session-expired state.
- **QA:** no endpoint accepts a customerId from the body; cross-tenant tests fail closed.
- **Acceptance:** every customer endpoint is scoped by session.
- **Depends on:** S1-09
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S2-02 — Wallet service and ledger
- **Backend:** `Wallet`, `WalletLedger`; `topUp`, `reserve`, `capture`, `release`, `refund`, `adjust`; idempotency; transaction + row lock/version; invariants.
- **Frontend:** none.
- **QA:** property tests: no negative balance; replaying a ledger key does nothing; reserve/capture/release sums are correct.
- **Acceptance:** wallet ledger is the only source of balance; every movement is auditable.
- **Depends on:** S2-01
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S2-03 — Top-up flow (mock + live adapter)
- **Backend:** `PaymentPort`; `MockPaymentAdapter`; `CinetPayAdapter` (port legacy initialize/verify) and/or `StripeAdapter` per D-005; create top-up intent; return URL; server verification.
- **Frontend:** wallet page, amount presets, payment method, pending/success/failure states.
- **QA:** mock success/failure/pending; amount/currency mismatch rejected; browser return never credits.
- **Acceptance:** a customer can top up in mock and see the ledger entry; live adapter is switchable by env.
- **Depends on:** S2-02, D-005
- **Skill:** `impeccable`, `emil-design-eng`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S2-04 — Payment webhook and idempotency
- **Backend:** public webhook with raw body; signature verification; `PaymentWebhook` unique `(provider, eventId)`; server-side `verifyPayment`; amount/currency/reference checks; replay-safe processing; retry queue.
- **Frontend:** none.
- **QA:** replay = same result; wrong amount/currency = rejected; unknown event = stored, not processed; failed processing retried.
- **Acceptance:** no top-up is credited twice; no event is lost silently.
- **Depends on:** S2-03
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S2-05 — Wallet UI and transaction history
- **Backend:** `GET /wallet`, `GET /wallet/ledger` paginated.
- **Frontend:** balance card, reserved amount, ledger table with type/date/amount/reference, empty/error/loading.
- **QA:** long references, many rows, mobile.
- **Acceptance:** the customer can reconcile every balance change.
- **Depends on:** S2-02
- **Skill:** `impeccable`, `break-ui`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S2-06 — Admin payments and webhooks `[P]`
- **Backend:** admin list/detail for payments and webhooks; replay action; audit.
- **Frontend:** admin payments/webhooks tables with filters and detail drawer.
- **QA:** role permissions; no secret/payload leakage beyond safe fields.
- **Acceptance:** an operator can diagnose a top-up without SQL.
- **Depends on:** S2-04
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S2-07 — Money tests and Sprint 2 exit
- **Backend:** unit/integration tests for wallet invariants, top-up, webhook replay, refunds.
- **Frontend:** E2E skeleton for top-up.
- **QA:** run `npm run verify`; manual mock top-up.
- **Acceptance:** S3 can start; money core is trustworthy.
- **Depends on:** S2-01…S2-06
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 2 exit criteria:** wallet ledger correct; top-up works in mock; webhook is replay-safe; admin can inspect payments.

---

## Sprint 3 — Dual catalog and pricing

**Goal:** show only verified inventory, with server-computed prices.
**Duration:** 5–7 days.
**Skills:** `impeccable`, `design-taste-frontend`, `break-ui`, `find-animation-opportunities`.

### S3-01 — PVACodes catalog sync
- **Backend:** `PvacodesAdapter.getCountries/getApps/getPrice/getBalance`; sync into `ProviderCatalogItem`; mapping country name ↔ ISO/display name; enable/disable; cache; stale data policy.
- **Frontend:** none.
- **QA:** provider failure → empty catalog with a clear message; no invented data.
- **Acceptance:** Instant catalog data comes only from PVACodes and an enabled price rule.
- **Depends on:** S2-07, S0-05
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-02 — DIDWW catalog sync
- **Backend:** `DidwwAdapter` token manager; countries; `did_groups?filter[number_type]=mobile`; available DIDs (if enabled); SKUs; capabilities; registration requirements; prices; sync into `ProviderNumber`.
- **Frontend:** none.
- **QA:** sandbox fixtures; mobile/SMS only when confirmed; no fallback inventory.
- **Acceptance:** rental catalog is backed by verified DIDWW data.
- **Depends on:** S2-07, S0-05
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-03 — Pricing engine
- **Backend:** `PriceRule` (product, country, provider, markup %, fixed fee, min margin, rounding, tax); FX snapshot; server quote endpoint; price snapshot on order; reject tampered client price.
- **Frontend:** none.
- **QA:** unit tests for rounding, taxes, margin, currency; tamper test.
- **Acceptance:** the price shown is the price charged; the server is the only source.
- **Depends on:** D-004, D-005
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-04 — Instant catalog API
- **Backend:** `GET /catalog/instant/countries`, `GET /catalog/instant/services?country=`, `GET /catalog/instant/quote`; availability/price; rate limit.
- **Frontend:** none.
- **QA:** empty country, out of stock, provider down, invalid filters.
- **Acceptance:** API returns only sellable items.
- **Depends on:** S3-01, S3-03
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-05 — Rental catalog API
- **Backend:** `GET /catalog/rental/countries`, `GET /catalog/rental/numbers?country=&type=MOBILE`, `GET /catalog/rental/quote`; capabilities, docs, period, price.
- **Frontend:** none.
- **QA:** non-mobile hidden; SMS capability honest; registration required flagged.
- **Acceptance:** API returns only numbers with confirmed type/capabilities.
- **Depends on:** S3-02, S3-03
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-06 — Instant catalog UI `[P]`
- **Backend:** none.
- **Frontend:** country selector, service/app grid, price, stock, search/filter, empty/error/loading, "obtenir un numéro" CTA (auth-aware).
- **QA:** long app names, many countries, 360px, keyboard.
- **Acceptance:** a customer can pick a country/app and reach checkout in ≤ 3 clicks.
- **Depends on:** S3-04
- **Skill:** `impeccable`, `design-taste-frontend`, `break-ui`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-07 — Rental catalog UI `[P]`
- **Backend:** none.
- **Frontend:** country/type filters, number cards (capabilities, setup/monthly price, period, documents), detail panel/sheet, "réserver" CTA.
- **QA:** missing capabilities, long numbers, no results, mobile sheet.
- **Acceptance:** the customer understands price, period, capabilities, and documents before reserving.
- **Depends on:** S3-05
- **Skill:** `impeccable`, `gestures`, `break-ui`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-08 — Admin catalog and pricing `[P]`
- **Backend:** admin list/edit price rules, enable/disable countries/services/numbers, sync now, provider cost visibility.
- **Frontend:** admin catalog/pricing tables, inline edit, validation, audit.
- **QA:** role permissions; price change audit; no secret.
- **Acceptance:** an operator can open a market without code changes.
- **Depends on:** S3-03, S3-04, S3-05
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S3-09 — Catalog tests and Sprint 3 exit
- **Backend:** adapter contract tests, pricing tests, empty/stock/provider-down tests.
- **Frontend:** visual/UX review of both catalogs.
- **QA:** `npm run verify`; manual mock catalog.
- **Acceptance:** S4 can start; catalogs are honest and priced server-side.
- **Depends on:** S3-01…S3-08
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 3 exit criteria:** both catalogs show verified inventory; prices are server-computed; empty/stock cases are honest.

---

## Sprint 4 — Checkout, unified orders, payment, expiry

**Goal:** create an order, reserve funds, pay, and track it without double sale or double charge.
**Duration:** 6–8 days.
**Skills:** `impeccable`, `choreograph`, `animate`, `gestures`, `apple-design`.

### S4-01 — Unified Order service and state machine
- **Backend:** `Order`, `OrderItem`, order number, transitions, timeline, audit; repository scoped by customer.
- **Frontend:** none.
- **QA:** invalid transitions rejected; idempotent create.
- **Acceptance:** every order follows one state machine.
- **Depends on:** S3-09
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-02 — Instant order creation and wallet reservation
- **Backend:** `POST /orders/instant`; validate catalog/price; create Order + InstantOrder; reserve wallet; handle insufficient balance; idempotency key.
- **Frontend:** checkout summary for Instant; top-up prompt if insufficient.
- **QA:** double submit = one order; tampered price rejected; insufficient balance = clear state.
- **Acceptance:** an Instant order is created and funds reserved before the provider call.
- **Depends on:** S4-01, S2-02
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-03 — Rental order creation and local lock
- **Backend:** `POST /orders/rental`; transaction + partial unique index; create Order + RentalSubscription + NumberAssignment `RESERVED`; optional DIDWW reservation; expiry.
- **Frontend:** rental checkout summary; documents warning.
- **QA:** two simultaneous requests → one 201, one 409; no double assignment.
- **Acceptance:** concurrency-safe rental reservation.
- **Depends on:** S4-01, S2-02, S3-05
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-04 — Wallet payment (debit/reserve) and order paid state
- **Backend:** `POST /orders/:id/pay`; wallet reservation; mark `PAID`; handle top-up shortfall; audit; idempotency.
- **Frontend:** pay button, wallet balance, inline top-up, pending state.
- **QA:** double pay = one debit; insufficient funds; expired order.
- **Acceptance:** order payment is atomic and idempotent.
- **Depends on:** S4-02, S4-03
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-05 — Payment webhook → order/top-up processing
- **Backend:** link `PaymentWebhook` to top-up/order; process once; reconcile; failure states; retry.
- **Frontend:** return page polls server status (never trusts URL).
- **QA:** replay, wrong amount, wrong currency, unknown reference, provider error.
- **Acceptance:** no payment is applied twice; the return page cannot mark paid.
- **Depends on:** S2-04, S4-04
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-06 — Order/reservation expiry job
- **Backend:** job every minute; expire unpaid orders; release wallet reservation; release local/DIDWW reservation; audit; idempotent.
- **Frontend:** expired state with retry.
- **QA:** unpaid order expires; number becomes available; no double release.
- **Acceptance:** abandoned checkouts do not block inventory.
- **Depends on:** S4-02, S4-03
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-07 — Checkout UI
- **Backend:** none.
- **Frontend:** `/checkout/[orderId]`: summary, price breakdown, wallet balance, top-up, CGV acceptance, pay, errors, mobile sticky CTA.
- **QA:** long descriptions, insufficient balance, expired order, keyboard, 360px.
- **Acceptance:** a customer can complete a mock checkout end-to-end.
- **Depends on:** S4-02, S4-03, S4-04
- **Skill:** `impeccable`, `choreograph`, `gestures`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-08 — Payment return/success pages
- **Backend:** `GET /orders/:id/status` (server truth).
- **Frontend:** `/checkout/return` polls; success/failure/pending; never trusts URL params; shows next step (code waiting or provisioning).
- **QA:** fake URL params cannot show success.
- **Acceptance:** the page reflects the real server state.
- **Depends on:** S4-05
- **Skill:** `impeccable`, `animate`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-09 — Order detail and timeline `[P]`
- **Backend:** `GET /orders/:id` with items, payment, timeline, provider refs.
- **Frontend:** order detail page, timeline, retry/cancel actions.
- **QA:** other customer's order = 404; long timeline; status labels.
- **Acceptance:** the customer understands what is happening at every step.
- **Depends on:** S4-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-10 — Admin order operations `[P]`
- **Backend:** admin list/detail; retry provisioning; cancel; refund; mark failed; audit.
- **Frontend:** admin orders table/filters/detail drawer/actions.
- **QA:** role permissions; refund does not leave a number active; audit entries.
- **Acceptance:** an operator can unblock any order without SQL.
- **Depends on:** S4-01, S4-06
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S4-11 — Checkout/concurrency tests and Sprint 4 exit
- **Backend:** double submit, concurrent reservation, webhook replay, price tamper, expiry.
- **Frontend:** E2E mock checkout.
- **QA:** `npm run verify`.
- **Acceptance:** S5 can start; no double sale/charge.
- **Depends on:** S4-01…S4-10
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 4 exit criteria:** order → pay → timeline works; concurrency safe; expiry works; admin can operate.

---

## Sprint 5 — Instant OTP fulfillment

**Goal:** number assigned → code received → capture; timeout/cancel → release.
**Duration:** 5–7 days.
**Skills:** `animate`, `choreograph`, `emil-design-eng`, `animation-performance`.

### S5-01 — PVACodes fulfillment adapter
- **Backend:** `orderNumber`, `getCode`, `cancelOrder`, `getHistory`, `getBalance`; error mapping; backoff; redacted URLs; timeout.
- **Frontend:** none.
- **QA:** fixtures for success, no code, out of stock, refused, rate limited, insufficient balance.
- **Acceptance:** adapter never leaks the key and maps every error.
- **Depends on:** S4-11, S3-01
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S5-02 — Provisioning and polling worker
- **Backend:** on paid order, call `getNumber`; store number/provider id; status `NUMBER_ASSIGNED`; schedule poll; exponential backoff; timeout; idempotent; no double poll/charge.
- **Frontend:** none.
- **QA:** two workers, same order = one code; provider 2003/429 backoff; timeout.
- **Acceptance:** exactly-once code capture.
- **Depends on:** S5-01
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S5-03 — Code encryption, storage, and retrieval
- **Backend:** AES-256-GCM; `codeCiphertext`; owner-only endpoint; rate limit; retention/masking per D-012; audit.
- **Frontend:** code reveal with copy, countdown, masked after expiry.
- **QA:** wrong customer = 404; expired code hidden; no code in logs.
- **Acceptance:** codes are private and temporary.
- **Depends on:** S5-02
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S5-04 — Timeout, cancel, release, refund
- **Backend:** auto-expire; `cancel_number`; if code arrived during cancel → capture; else release; statuses; notifications; idempotent.
- **Frontend:** cancel button with confirmation; "no code" guidance; retry.
- **QA:** timeout, manual cancel, cancel-race, provider error.
- **Acceptance:** no code = no charge; funds released.
- **Depends on:** S5-02
- **Skill:** `impeccable`, `gestures`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S5-05 — Instant order live page
- **Backend:** `GET /instant-orders/:id` + SSE or short polling; status.
- **Frontend:** number, copy, app instructions, countdown, live status, code reveal, cancel, success.
- **QA:** slow network, reconnect, mobile, reduced motion.
- **Acceptance:** the customer always knows whether to wait, retry, or cancel.
- **Depends on:** S5-02, S5-03
- **Skill:** `animate`, `choreograph`, `emil-design-eng`, `animation-performance`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S5-06 — Instant history and admin operations `[P]`
- **Backend:** customer history; admin list/detail, manual cancel, provider balance, stuck orders.
- **Frontend:** history table; admin instant orders with status and actions.
- **QA:** filters, pagination, role permissions.
- **Acceptance:** a customer and an operator can find any instant order.
- **Depends on:** S5-04
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S5-07 — Instant tests and Sprint 5 exit
- **Backend:** success, timeout, cancel-race, provider errors, double poll, encryption.
- **Frontend:** E2E mock instant flow.
- **QA:** `npm run verify`.
- **Acceptance:** S6 can start; Instant is sellable in mock.
- **Depends on:** S5-01…S5-06
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 5 exit criteria:** Instant flow works in mock end-to-end; no code = no charge; codes private.

---

## Sprint 6 — Rental fulfillment and KYC

**Goal:** reserve → DIDWW order → activate; KYC blocks when required.
**Duration:** 7–9 days.
**Skills:** `impeccable`, `gestures`, `break-ui`, `mobile-native`.

### S6-01 — DIDWW rental adapter
- **Backend:** token manager (cache/renew); countries; DID groups; available DIDs; reservations; orders; DIDs; balance; SMS trunks; callbacks; error mapping; `verifyWebhook`.
- **Frontend:** none.
- **QA:** sandbox token/order flow; expiry/refresh; 401/429; fixtures.
- **Acceptance:** rental provisioning uses only the adapter; no raw fetch in services.
- **Depends on:** S4-11, S3-02
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S6-02 — Rental provisioning service
- **Backend:** on paid order, create DIDWW order/reservation; store provider refs; poll/status; transition `PROVISIONING → ACTIVE`; failure state; idempotency; admin retry.
- **Frontend:** provisioning status page.
- **QA:** provider success/failure/timeout; retry; no double order.
- **Acceptance:** a paid rental activates exactly once.
- **Depends on:** S6-01
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S6-03 — SMS trunk/callback configuration
- **Backend:** configure DIDWW SMS trunk/group for the DID; callback endpoint; signature verification; store inbound SMS if approved; idempotent.
- **Frontend:** SMS inbox (if in scope) with empty/error states.
- **QA:** callback signature; replay; unknown DID; long message.
- **Acceptance:** inbound SMS is received only for the owning customer.
- **Depends on:** S6-01, D-007
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S6-04 — KYC documents
- **Backend:** multipart upload; type/size/checksum; encryption; `CustomerDocument`; PENDING/APPROVED/REJECTED; admin review; block activation.
- **Frontend:** upload page, required-docs checklist, status, rejection reason, retry.
- **QA:** oversized/wrong type; duplicate; unauthorized access; admin approve/reject.
- **Acceptance:** no activation without required approved documents.
- **Depends on:** S6-02, D-007
- **Skill:** `impeccable`, `mobile-native`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S6-05 — Activation, period, invoice
- **Backend:** set `ACTIVE`, periodStart/End, renewal date; capture reservation; create invoice; notification/email; audit.
- **Frontend:** activation success page with number, capabilities, renewal date, invoice link.
- **QA:** invoice totals; period math; duplicate activation.
- **Acceptance:** activation and billing are atomic.
- **Depends on:** S6-02
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S6-06 — Rental order UI
- **Backend:** none.
- **Frontend:** rental checkout (documents, terms, price, period), provisioning timeline, number reveal, next steps.
- **QA:** documents required/optional; long content; mobile.
- **Acceptance:** the customer understands what they get and when.
- **Depends on:** S6-02, S6-04
- **Skill:** `impeccable`, `gestures`, `break-ui`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S6-07 — Admin KYC and provisioning `[P]`
- **Backend:** document queue/detail/approve/reject; provisioning retry; release; audit.
- **Frontend:** admin documents, rental detail, actions.
- **QA:** role permissions; rejection reason required; no document leakage.
- **Acceptance:** an operator can unblock a rental without SQL.
- **Depends on:** S6-04, S6-05
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S6-08 — Rental tests and Sprint 6 exit
- **Backend:** provisioning success/failure, registration required, concurrency, callback signature.
- **Frontend:** E2E mock rental flow.
- **QA:** `npm run verify`.
- **Acceptance:** S7 can start; rental is sellable in mock.
- **Depends on:** S6-01…S6-07
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 6 exit criteria:** rental activates in mock; KYC blocks correctly; provisioning failures are recoverable.

---

## Sprint 7 — Account, invoices, notifications, support

**Goal:** the customer can live with the product after purchase.
**Duration:** 5–7 days.
**Skills:** `impeccable`, `break-ui`, `mobile-native`.

### S7-01 — Account dashboard
- **Backend:** `GET /account/summary`: wallet, active rentals, recent orders, notifications, quick actions.
- **Frontend:** dashboard cards, empty states, onboarding checklist.
- **QA:** new account, many orders, zero data, mobile.
- **Acceptance:** the customer sees the next action at a glance.
- **Depends on:** S6-08
- **Skill:** `impeccable`, `mobile-native`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S7-02 — My numbers
- **Backend:** list/detail rentals: number, capabilities, period, status, renewal, cancel-at-period-end, invoices, documents.
- **Frontend:** list/detail, status badges, renewal date, cancellation flow.
- **QA:** suspended/cancelled/expired states; long numbers; empty.
- **Acceptance:** the customer can manage every rented number.
- **Depends on:** S6-05
- **Skill:** `impeccable`, `break-ui`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S7-03 — Invoices and receipts
- **Backend:** numbering; HTML/PDF; snapshot billing details; list/download; email; access control.
- **Frontend:** invoice list/detail/download; empty/error.
- **QA:** totals match payment; other customer = 404; PDF opens.
- **Acceptance:** every payment has a consistent invoice.
- **Depends on:** S6-05, D-013
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S7-04 — Notifications center
- **Backend:** list, unread count, mark read; types for order/payment/rental/document/support; email outbox.
- **Frontend:** notification bell/drawer/page; read/unread; empty.
- **QA:** cross-tenant isolation; many notifications; mobile.
- **Acceptance:** important events are visible in-app and by email.
- **Depends on:** S6-08
- **Skill:** `impeccable`, `gestures`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S7-05 — Support tickets
- **Backend:** create/list/detail/reply; status; admin queue; audit; no secrets/documents in tickets.
- **Frontend:** customer form/list/thread; admin reply.
- **QA:** unauthorized access; long messages; attachments (if allowed) safe.
- **Acceptance:** a customer can get help without email.
- **Depends on:** S7-01, D-014
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S7-06 — Billing profile
- **Backend:** billing name/address/country/VAT/phone; validation; snapshot on invoice.
- **Frontend:** profile form with validation and saved state.
- **QA:** required fields per country; long values; non-Latin.
- **Acceptance:** invoices use the customer's billing data.
- **Depends on:** S7-03
- **Skill:** `impeccable`, `break-ui`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S7-07 — Transactional emails
- **Backend:** templates: welcome/verify, top-up, order paid, number assigned, code ready, no code/refund, rental active, renewal soon, payment failed, suspended, cancelled, document approved/rejected, ticket reply.
- **Frontend:** email-safe HTML templates.
- **QA:** log adapter outbox; no secrets/codes beyond the intended recipient.
- **Acceptance:** every critical event sends the right email.
- **Depends on:** S7-04
- **Skill:** `docs` (copy) + `impeccable` (email layout)
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S7-08 — Account tests and Sprint 7 exit
- **Backend:** tenant isolation, invoice consistency, notification read state.
- **Frontend:** E2E account flows.
- **QA:** `npm run verify`.
- **Acceptance:** S8 can start; the customer area is complete.
- **Depends on:** S7-01…S7-07
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 7 exit criteria:** customer can see orders, numbers, invoices, notifications, and support.

---

## Sprint 8 — Admin console

**Goal:** operate the business without SQL.
**Duration:** 5–7 days.
**Skills:** `impeccable`, `break-ui`.

### S8-01 — Admin shell and dashboard
- **Backend:** aggregate metrics: revenue, orders by status, active rentals, failed provisioning, low balances, open tickets.
- **Frontend:** admin navigation, dashboard cards, alerts, recent activity.
- **QA:** permissions, empty data, large numbers.
- **Acceptance:** an operator sees what needs attention first.
- **Depends on:** S7-08
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S8-02 — Orders/payments/webhooks admin
- **Backend:** filters, detail, retry/cancel/refund, replay webhook, export.
- **Frontend:** tables, filters, detail drawer, confirmation dialogs.
- **QA:** destructive actions confirmed; audit; role permissions.
- **Acceptance:** every payment/order issue is diagnosable.
- **Depends on:** S8-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S8-03 — Instant/rental operations admin
- **Backend:** instant orders, rental subscriptions, provider refs, retry, release, balance.
- **Frontend:** operational tables and detail views.
- **QA:** status filters; stuck orders; manual actions.
- **Acceptance:** an operator can unblock Instant and Rent.
- **Depends on:** S8-02
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S8-04 — Catalog/pricing admin
- **Backend:** countries/services/numbers, price rules, markup, enable/disable, sync.
- **Frontend:** inline editing, validation, preview, audit.
- **QA:** invalid markup rejected; price changes audited.
- **Acceptance:** markets can be opened/closed without deploy.
- **Depends on:** S8-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S8-05 — Documents/KYC admin
- **Backend:** queue, detail, approve/reject, reason, audit, signed download.
- **Frontend:** document queue and viewer.
- **QA:** no document leakage; role permissions.
- **Acceptance:** KYC is reviewable and auditable.
- **Depends on:** S8-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S8-06 — Integrations admin
- **Backend:** status/test for PVACodes, DIDWW, payments, email, storage, jobs; masked config.
- **Frontend:** cards with configured/missing/mode/test, no secrets.
- **QA:** test actions side-effect free; no key in response/log.
- **Acceptance:** an operator knows what to fill without reading code.
- **Depends on:** S1-04, S8-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S8-07 — Audit log viewer and Sprint 8 exit
- **Backend:** filter by actor/action/target/date; export.
- **Frontend:** audit table/detail.
- **QA:** immutable-looking entries; no secrets.
- **Acceptance:** sensitive actions are traceable; S9 can start.
- **Depends on:** S8-01…S8-06
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 8 exit criteria:** admin can operate catalog, orders, payments, rentals, documents, integrations, audit.

---

## Sprint 9 — Renewals, jobs, reconciliation, operations

**Goal:** the service survives after the first sale without manual intervention.
**Duration:** 5–7 days.
**Skills:** `impeccable` (ops screens), `opencode` (queues/CI).

### S9-01 — Rental renewal and dunning
- **Backend:** daily job; J-7/J-1 notifications; wallet debit; grace period; retry; statuses; audit.
- **Frontend:** renewal banner, low balance, top-up CTA.
- **QA:** sufficient/insufficient balance; grace; retry; timezone.
- **Acceptance:** renewals run without manual action.
- **Depends on:** S8-07, D-006
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S9-02 — Suspension and release
- **Backend:** after grace → `SUSPENDED`; after policy → `RELEASED` at DIDWW; never release paid; audit.
- **Frontend:** suspended/released states and guidance.
- **QA:** paid number never released; provider release failure retried.
- **Acceptance:** no orphan billed DID; no wrongful release.
- **Depends on:** S9-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S9-03 — Payment reconciliation
- **Backend:** compare local payments with provider; replay missing webhooks; alert mismatch; idempotent.
- **Frontend:** admin reconciliation view.
- **QA:** pending too long; amount mismatch; provider down.
- **Acceptance:** no payment is silently lost.
- **Depends on:** S9-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S9-04 — Provider balance sync and alerts
- **Backend:** PVACodes/DIDWW balance; low threshold; notification/email; admin card.
- **Frontend:** balance cards and alert banners.
- **QA:** low balance; provider error; stale data.
- **Acceptance:** an empty balance is visible before sales fail.
- **Depends on:** S9-01
- **Skill:** `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S9-05 — Webhook retry/dead-letter
- **Backend:** retry with backoff; attempts; dead-letter; admin replay; alert.
- **Frontend:** webhook status and replay.
- **QA:** permanent failure; duplicate replay; alert.
- **Acceptance:** no webhook is lost.
- **Depends on:** S9-03
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S9-06 — BullMQ queue driver
- **Backend:** `QUEUE_DRIVER=inline|bullmq`; Redis; separate worker; graceful shutdown; retries; idempotent jobs.
- **Frontend:** none.
- **QA:** restart loses no job; duplicate execution safe.
- **Acceptance:** production jobs are durable.
- **Depends on:** S9-05
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S9-07 — Observability
- **Backend:** structured logs, requestId, metrics, alerts, health/readiness.
- **Frontend:** admin health panel.
- **QA:** no secret/code in logs; alert triggers.
- **Acceptance:** an incident is visible before customers report it.
- **Depends on:** S9-06
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S9-08 — Sprint 9 exit
- **QA:** renewal/release/reconcile scenarios; runbooks.
- **Acceptance:** S10 can start.
- **Depends on:** S9-01…S9-07
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 9 exit criteria:** renewals, release, reconciliation, queues, and alerts operate automatically.

---

## Sprint 10 — Hardening, legal, launch

**Goal:** open to the public without avoidable incidents.
**Duration:** 5–7 days.
**Skills:** `impeccable`, `break-ui`, `mobile-native`, `remove-animations`, `animation-performance`, `design-taste-frontend`.

### S10-01 — Security hardening
- **Backend:** Helmet, CORS strict, secure cookies, trust proxy, body limits, global + per-IP rate limits, timeouts, dependency audit.
- **Frontend:** security headers, safe links, no secret in client bundle.
- **QA:** abuse/load smoke tests; secret scan.
- **Acceptance:** basic abuse does not collapse the API.
- **Depends on:** S9-08
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-02 — Tenant isolation audit
- **Backend:** every query scoped; composite FKs; cross-tenant tests; consider RLS.
- **Frontend:** none.
- **QA:** attempt cross-customer access on every endpoint.
- **Acceptance:** no cross-tenant access possible.
- **Depends on:** S10-01
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-03 — Legal pages
- **Backend:** none.
- **Frontend:** CGV, privacy, cookies, legal notice, refund/cancellation, acceptable use, data retention.
- **QA:** links, mobile, readability; legal review.
- **Acceptance:** pages validated by counsel before launch.
- **Depends on:** D-011, D-012, D-013
- **Skill:** `design-taste-frontend`, `impeccable`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-04 — Backups and restore drill
- **Backend/Infra:** PostgreSQL + documents backup; restore test; documented RPO/RTO.
- **Frontend:** none.
- **QA:** restore into a clean environment; verify data.
- **Acceptance:** a dated restore drill succeeds.
- **Depends on:** S10-02
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-05 — Load and abuse tests
- **Backend:** catalog/order/webhook load; rate-limit behavior; provider timeout.
- **Frontend:** Core Web Vitals; mobile.
- **QA:** results recorded; bottlenecks fixed.
- **Acceptance:** launch traffic is within capacity.
- **Depends on:** S10-01
- **Skill:** `animation-performance` (web vitals) + `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-06 — E2E suite
- **Backend:** test data and mock mode.
- **Frontend:** Playwright: register → top up → instant order → code; rental → KYC → activate → renew → cancel; admin flows.
- **QA:** runs in CI.
- **Acceptance:** critical paths are covered.
- **Depends on:** S10-05
- **Skill:** `opencode`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-07 — Design audit and polish
- **Backend:** none.
- **Frontend:** apply `break-ui` worst-case data; fix layout/overflow; mobile-native fixes; remove unnecessary motion; landing page polish.
- **QA:** 360px, 768px, 1440px; keyboard; reduced motion; dark mode.
- **Acceptance:** no broken UI with pathological data.
- **Depends on:** S10-06
- **Skill:** `impeccable`, `break-ui`, `mobile-native`, `remove-animations`, `design-taste-frontend`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-08 — Go-live checklist and launch
- **Backend/Infra:** `INTEGRATION_MODE=live`, `SALES_ENABLED=true`, migrations, DNS/TLS, secrets, monitoring, on-call.
- **Frontend:** final content, legal links, status page.
- **QA:** sandbox → live smoke; first real sale with small amount; refund procedure ready.
- **Acceptance:** §13 checklist signed.
- **Depends on:** S10-01…S10-07
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

### S10-09 — Post-launch review
- **Backend/Frontend/QA:** review metrics, incidents, support tickets; prioritize Phase 11.
- **Acceptance:** post-launch report written.
- **Depends on:** S10-08
- **Skill:** `docs`
- **Status:** `TODO` · Owner: — · Started: — · Commit: —

**Sprint 10 exit criteria:** security, legal, backups, E2E, design quality, and go-live checks complete.

---

## Phase 11 (out of scope for launch)

- Mobile app (React Native/Expo) — `animate-expo`.
- SMS/voice plans and quotas.
- Outbound voice, call recording.
- eSIM, proxies.
- Affiliate/promo/multi-user teams.
- Public partner API.
- Number portability.
- Live multi-currency FX.

Do not start Phase 11 before the first real sale and a post-launch review.

---

## 8. File map

### 8.1 Backend — create

```
apps/api/src/config/configuration.ts
apps/api/src/config/env.validation.ts
apps/api/src/integrations/integrations.module.ts
apps/api/src/integrations/email/email.port.ts
apps/api/src/integrations/email/brevo.adapter.ts
apps/api/src/integrations/email/log.adapter.ts
apps/api/src/integrations/payments/payment.port.ts
apps/api/src/integrations/payments/cinetpay.adapter.ts
apps/api/src/integrations/payments/stripe.adapter.ts
apps/api/src/integrations/payments/mock-payment.adapter.ts
apps/api/src/integrations/instant/instant-provider.port.ts
apps/api/src/integrations/instant/pvacodes.adapter.ts
apps/api/src/integrations/instant/mock-instant.adapter.ts
apps/api/src/integrations/rental/rental-provider.port.ts
apps/api/src/integrations/rental/didww.adapter.ts
apps/api/src/integrations/rental/mock-rental.adapter.ts
apps/api/src/integrations/storage/document-storage.port.ts
apps/api/src/integrations/storage/local.adapter.ts
apps/api/src/integrations/storage/s3.adapter.ts
apps/api/src/integrations/fx/fx-rate.port.ts
apps/api/src/integrations/fx/manual.adapter.ts
apps/api/src/catalog/catalog.module.ts
apps/api/src/catalog/instant-catalog.service.ts
apps/api/src/catalog/rental-catalog.service.ts
apps/api/src/pricing/pricing.module.ts
apps/api/src/pricing/pricing.service.ts
apps/api/src/orders/orders.module.ts
apps/api/src/orders/orders.service.ts
apps/api/src/orders/orders.controller.ts
apps/api/src/orders/order-state.ts
apps/api/src/wallet/wallet.module.ts
apps/api/src/wallet/wallet.service.ts
apps/api/src/wallet/wallet.controller.ts
apps/api/src/payments/payments.module.ts
apps/api/src/payments/payments.service.ts
apps/api/src/payments/payments.controller.ts
apps/api/src/payments/payment-webhook.controller.ts
apps/api/src/payments/reconciliation.service.ts
apps/api/src/instant/instant.module.ts
apps/api/src/instant/instant.service.ts
apps/api/src/instant/instant.controller.ts
apps/api/src/instant/instant-poll.service.ts
apps/api/src/instant/code-crypto.service.ts
apps/api/src/rentals/rentals.module.ts
apps/api/src/rentals/rentals.service.ts
apps/api/src/rentals/rentals.controller.ts
apps/api/src/rentals/provisioning.service.ts
apps/api/src/rentals/renewal.service.ts
apps/api/src/rentals/release.service.ts
apps/api/src/documents/documents.module.ts
apps/api/src/documents/documents.service.ts
apps/api/src/documents/documents.controller.ts
apps/api/src/invoices/invoices.module.ts
apps/api/src/invoices/invoices.service.ts
apps/api/src/notifications/notifications.module.ts
apps/api/src/notifications/notifications.service.ts
apps/api/src/support/support.module.ts
apps/api/src/support/support.service.ts
apps/api/src/support/support.controller.ts
apps/api/src/jobs/jobs.module.ts
apps/api/src/jobs/scheduler.service.ts
apps/api/src/jobs/queues.ts
apps/api/src/audit/audit.service.ts
apps/api/src/worker.ts
```

### 8.2 Frontend — create

```
apps/web/src/app/(public)/page.tsx
apps/web/src/app/(public)/instant/page.tsx
apps/web/src/app/(public)/rent/page.tsx
apps/web/src/app/(public)/how-it-works/page.tsx
apps/web/src/app/(public)/pricing/page.tsx
apps/web/src/app/(public)/faq/page.tsx
apps/web/src/app/(public)/legal/terms/page.tsx
apps/web/src/app/(public)/legal/privacy/page.tsx
apps/web/src/app/(public)/legal/cookies/page.tsx
apps/web/src/app/(public)/legal/mentions/page.tsx
apps/web/src/app/(public)/legal/refund/page.tsx
apps/web/src/app/(auth)/login/page.tsx
apps/web/src/app/(auth)/register/page.tsx
apps/web/src/app/(auth)/verify-email/page.tsx
apps/web/src/app/(auth)/forgot-password/page.tsx
apps/web/src/app/(auth)/reset-password/page.tsx
apps/web/src/app/account/page.tsx
apps/web/src/app/account/wallet/page.tsx
apps/web/src/app/account/orders/page.tsx
apps/web/src/app/account/orders/[id]/page.tsx
apps/web/src/app/account/numbers/page.tsx
apps/web/src/app/account/numbers/[id]/page.tsx
apps/web/src/app/account/invoices/page.tsx
apps/web/src/app/account/documents/page.tsx
apps/web/src/app/account/notifications/page.tsx
apps/web/src/app/account/support/page.tsx
apps/web/src/app/account/settings/page.tsx
apps/web/src/app/checkout/[orderId]/page.tsx
apps/web/src/app/checkout/return/page.tsx
apps/web/src/app/checkout/success/[orderId]/page.tsx
apps/web/src/app/admin/page.tsx
apps/web/src/app/admin/orders/page.tsx
apps/web/src/app/admin/orders/[id]/page.tsx
apps/web/src/app/admin/payments/page.tsx
apps/web/src/app/admin/webhooks/page.tsx
apps/web/src/app/admin/rentals/page.tsx
apps/web/src/app/admin/instant/page.tsx
apps/web/src/app/admin/catalog/page.tsx
apps/web/src/app/admin/documents/page.tsx
apps/web/src/app/admin/integrations/page.tsx
apps/web/src/app/admin/audit/page.tsx
apps/web/src/app/admin/customers/page.tsx
apps/web/src/components/ui/*.tsx
apps/web/src/components/catalog/*.tsx
apps/web/src/components/checkout/*.tsx
apps/web/src/components/account/*.tsx
apps/web/src/components/admin/*.tsx
apps/web/src/lib/api.ts
apps/web/src/lib/auth.ts
apps/web/src/lib/format.ts
apps/web/src/lib/money.ts
```

### 8.3 Modify

```
apps/api/src/app.module.ts
apps/api/src/main.ts
apps/api/prisma/schema.prisma
apps/api/prisma/migrations/*
package.json
compose.yml
.env.example
README.md
docs/architecture-and-roadmap.md (archive/replace)
```

### 8.4 Delete/archive

See §6.

---

## 9. Skill map by phase

| Phase | Primary skills | Why |
|---|---|---|
| S0 | `deep-research`, `docs` | Provider/regulatory research, decision records |
| S1 | `impeccable`, `design-taste-frontend`, `emil-design-eng`, `mobile-native`, `opencode` | Design system, shells, CI |
| S2 | `impeccable`, `emil-design-eng`, `gestures`, `animate` | Wallet/top-up UX, mobile payment |
| S3 | `impeccable`, `design-taste-frontend`, `break-ui`, `find-animation-opportunities` | Catalogs, pricing, worst-case data |
| S4 | `impeccable`, `choreograph`, `animate`, `gestures`, `apple-design` | Checkout, state transitions, fluidity |
| S5 | `animate`, `choreograph`, `emil-design-eng`, `animation-performance` | Live code reveal, countdown, status |
| S6 | `impeccable`, `gestures`, `break-ui`, `mobile-native` | Rental catalog, KYC, sheets |
| S7 | `impeccable`, `break-ui`, `mobile-native` | Account, invoices, notifications |
| S8 | `impeccable`, `break-ui` | Dense admin screens |
| S9 | `impeccable`, `opencode` | Ops screens, queues, observability |
| S10 | `impeccable`, `break-ui`, `mobile-native`, `remove-animations`, `animation-performance`, `design-taste-frontend` | Audit, stress, mobile, polish |
| Phase 11 | `animate-expo`, `mobile-native` | Mobile app |

**Do not** use `design-taste-frontend` on admin screens. **Do not** use `deep-research` for UI tasks. Load only what the task lists.

---

## 10. Sprint summary ledger

Update counts after each task.

| Sprint | Total | Done | In progress | Blocked |
|---|---:|---:|---:|---:|
| S0 | 8 | 0 | 0 | 0 |
| S1 | 9 | 0 | 0 | 0 |
| S2 | 7 | 0 | 0 | 0 |
| S3 | 9 | 0 | 0 | 0 |
| S4 | 11 | 0 | 0 | 0 |
| S5 | 7 | 0 | 0 | 0 |
| S6 | 8 | 0 | 0 | 0 |
| S7 | 8 | 0 | 0 | 0 |
| S8 | 7 | 0 | 0 | 0 |
| S9 | 8 | 0 | 0 | 0 |
| S10 | 9 | 0 | 0 | 0 |
| **Total** | **91** | **0** | **0** | **0** |

---

## 11. Done Log

Append one row per completed task. Do not edit previous rows.

| Date | Task | Commit | Verified by | Notes |
|---|---|---|---|---|
| — | — | — | — | — |

---

## 12. Blockers

> These apply to the **post-MVP roadmap**. The MVP blockers live in `docs/MVP_PLAN.md` §8. Decisions D-004, D-005, D-006, D-007, D-011, D-012, D-013, D-014 and D-015 are now `DECIDED`; rows B-002…B-005 are kept for history.

| ID | Blocker | Task | Owner | Since | Resolution |
|---|---|---|---|---|---|
| B-001 | DIDWW mobile + SMS availability per country not yet confirmed | S0-05, S3-02, S6-01 | engineering | 2026-12-03 | Run sandbox spike; update PROVIDER_NOTES (MVP task M0-04) |
| B-002 | ~~Currency/markets not decided~~ | D-004 | product | 2026-12-03 | **Resolved 2026-12-03:** multi-currency EUR/XAF/USD, no live FX |
| B-003 | ~~Payment provider not decided~~ | D-005 | product | 2026-12-03 | **Resolved 2026-12-03:** CinetPay + Stripe + mock |
| B-004 | ~~KYC/retention rules not decided~~ | D-007, D-012 | product/legal | 2026-12-03 | **Resolved 2026-12-03:** conditional KYC; 72h OTP / 12mo documents / 10y invoices |
| B-005 | ~~Abuse policy not decided~~ | D-011 | product/legal | 2026-12-03 | **Resolved 2026-12-03:** acceptable-use policy + velocity limits + manual review |

---

## 13. Launch checklist

- [ ] All S0–S10 tasks `DONE` or explicitly carried over with owner approval.
- [ ] `SALES_ENABLED=true` only after every acceptance test passes.
- [ ] `INTEGRATION_MODE=live` only after sandbox verification.
- [ ] PVACodes/DIDWW/payment balances funded and alerts configured.
- [ ] DIDWW mobile + SMS capabilities verified per live country.
- [ ] KYC rules validated and documents encrypted.
- [ ] Payment webhooks replay-safe; refund procedure documented.
- [ ] Renewal/grace/suspension/release tested.
- [ ] Tenant isolation tests pass.
- [ ] No secret in Git, logs, admin, or client bundle.
- [ ] Legal pages reviewed by counsel.
- [ ] Backups and restore drill done.
- [ ] Monitoring/alerting/on-call ready.
- [ ] E2E critical paths pass in CI.
- [ ] First small real sale completed and refunded if needed.
- [ ] Support process and SLA ready.
- [ ] Post-launch review scheduled.

---

## 14. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| DIDWW lacks mobile/SMS in a target country | Cannot sell that market | Hide the market; verify in S0-05; label non-SMS as such |
| PVACodes rate limits / API changes | Order failures | Backoff, circuit breaker, provider status admin, contract tests |
| OTP abuse/fraud | Payment/provider account risk | Velocity limits, KYC thresholds, acceptable-use policy, manual review |
| Double sale/double charge | Financial loss/trust | Partial unique index, transactions, idempotency keys, concurrency tests |
| Provider key leakage | Account compromise | Server-only, redacted logs, secret manager, rotation |
| Wallet accounting bug | Financial loss | Ledger invariants, property tests, reconciliation, audit |
| KYC document leakage | Legal/regulatory | Encryption, private storage, signed URLs, access audit |
| Renewal failure | Orphan numbers/costs | Dunning, grace, release job, provider reconciliation |
| Scope creep (SMS/voice/eSIM/mobile) | Delays launch | D-009; Phase 11 gate |
| Legacy code confusing agents | Wrong implementation | S1 removal; AGENTS.md supersedes old docs |

---

## 15. Glossary

- **Instant** — temporary OTP number product (PVACodes).
- **Rent** — rented number product (DIDWW).
- **Reserve** — move wallet funds from available to reserved.
- **Capture** — consume reserved funds after success.
- **Release** — return reserved funds to available after failure/cancel.
- **Provisioning** — buying/configuring the number at the provider.
- **DID** — a phone number provided by DIDWW.
- **OTP** — one-time password/code received by SMS.
- **KYC** — identity/registration documents required for a number.
- **Dunning** — renewal reminders and grace before suspension.
