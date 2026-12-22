# VNumber — Decisions Log

> Status values: `OPEN`, `DECIDED`, `SUPERSEDED`.
> A task that depends on an `OPEN` decision must be marked `BLOCKED` until it is resolved.
> Update this file before changing product scope, providers, currency, or payment rules.

Last updated: 2026-12-22

---

## D-001 — Product scope: Instant + Rent on one platform

- **Status:** `DECIDED`
- **Decision:** VNumber sells two products from the same account and wallet:
  1. **VNumber Instant** — temporary OTP numbers via PVACodes.
  2. **VNumber Rent** — rented numbers via DIDWW.
- **Consequences:** unified accounts, wallet, orders, payments, invoices, notifications, support, admin. Two fulfillment pipelines.
- **Owner:** product owner.
- **Date:** 2026-12-03.

---

## D-002 — Providers: PVACodes for Instant, DIDWW for Rent

- **Status:** `DECIDED` (capability spike in M0-04)
- **Decision:** PVACodes is the Instant provider; DIDWW is the Rent provider.
- **Consequences:** two provider ports, separate auth, separate error mapping, separate sandbox credentials.
- **Risk:** DIDWW mobile/SMS availability per country must be confirmed. If a country lacks mobile inventory or SMS inbound, the rental catalog must hide it or label it as non-SMS.
- **Owner:** product owner + engineering.
- **Date:** 2026-12-03.

---

## D-003 — Wallet-first money model

- **Status:** `DECIDED`
- **Decision:** Customers top up a **wallet**. Orders reserve funds, capture on success, and release on failure. Rental renewals debit the wallet.
- **Why:** Instant orders are small and provider billing happens only when a code arrives. Wallet reserve/capture avoids charging customers for codes that never arrive and avoids per-order card fees.
- **Consequences:**
  - `Wallet` + `WalletLedger` are core models.
  - Checkout handles "insufficient balance → top up → pay".
  - Refunds are wallet credits; withdrawal/refund to the original payment provider is an admin procedure.
  - Direct card checkout per order is deferred (can be added later behind `PaymentPort`).
- **Alternative:** direct payment per order with pre-authorization; rejected for MVP because of micro-payment fees and refund complexity.
- **Owner:** product owner.
- **Date:** 2026-12-03.

---

## D-004 — Sale currency and markets

- **Status:** `SUPERSEDED` (by D-019, 2026-12-22)
- **Decision:** **multi-currency**. Launch currencies: **EUR, XAF, USD**.
  - One wallet per `(customerId, currency)`.
  - `currency` is stored on every order, payment, invoice, ledger entry, and price rule.
  - **No live FX conversion at checkout.** A price is defined per currency by an admin FX/markup rule; the rate used is snapshotted on the order.
  - A customer pays in the currency of the wallet/order; the platform never *silently* converts a balance (see D-016 for the explicit path).
- **Why:** the product targets both European and Central-African markets, and CinetPay settles XAF while Stripe settles EUR/USD.
- **Consequences:**
  - Pricing tables are per currency (provider cost → markup → fee → tax).
  - Admin must maintain FX rates and per-currency price rules.
  - Reporting aggregates per currency, never by summing across currencies without a stated rate.
- **Out of scope:** live FX conversion at checkout, automatic re-pricing on rate change, crypto.
- **Blocks:** none.
- **Owner:** product owner + finance.
- **Date:** 2026-12-03 (amended 2026-12-10).

---

## D-005 — Payment providers

- **Status:** `DECIDED`
- **Decision:** **both** payment providers, behind one `PaymentPort`:
  - **CinetPay** — Mobile Money (XAF; also EUR/USD where supported).
  - **Stripe** — card (EUR/USD).
  - `MockPaymentAdapter` for local development and tests.
- **Rules:**
  - Wallet top-up only. No direct per-order card charge.
  - Each top-up intent is bound to exactly one provider and one currency.
  - Webhooks are idempotent, signature-verified, and stored before processing.
  - A provider may be disabled per currency via admin configuration.
- **Consequences:**
  - Two webhook endpoints, two signature schemes, two reconciliation jobs.
  - The checkout shows only providers enabled for the selected currency.
- **Blocks:** none.
- **Owner:** product owner.
- **Date:** 2026-12-03.

---

## D-006 — Rental billing period

- **Status:** `DECIDED`
- **Decision:** **monthly** rentals only (30-day billing period, anniversary-based).
- **Rules:**
  - Price shown per month, plus any one-time setup fee.
  - Next renewal date visible on the number detail page and in notifications.
  - MVP: renewal is a wallet debit attempt at the renewal date; failure → number enters `PAYMENT_DUE` and a manual/admin recovery path.
  - Cancel = stop renewal at period end; number is released to the provider after the paid period ends.
- **Out of scope for MVP:** daily/weekly terms, automatic dunning ladders, grace tiers, auto-suspension/auto-release automation (post-MVP).
- **Blocks:** none.
- **Owner:** product owner.
- **Date:** 2026-12-03.

---

## D-007 — KYC / registration rules

- **Status:** `DECIDED`
- **Decision:** **no platform-wide KYC.** Documents are collected **only when a specific DIDWW DID group requires registration** for a specific country/number.
- **Rules:**
  - The rental catalog labels each number as `no registration required` or `registration required`.
  - When required, checkout collects the exact document set DIDWW demands for that DID group — nothing more.
  - Documents are encrypted at rest, access-logged, visible only in the admin review screen, and never exposed in the customer API response body.
  - A customer can be pre-verified so later purchases skip re-upload.
  - No document is collected for VNumber Instant.
- **Why:** collecting identity documents that no provider requires adds cost, risk, and friction for no benefit.
- **Consequences:**
  - `CustomerDocument` + `VerificationCase` are conditional models, not a mandatory onboarding gate.
  - Admin needs a review queue only for numbers that require it.
  - Retention is governed by D-012.
- **Blocks:** none.
- **Owner:** product owner.
- **Date:** 2026-12-03.

---

## D-008 — Legacy removal

- **Status:** `DECIDED`
- **Decision:** remove the legacy `backend/` and `frontend/` applications, legacy Docker/SQLite/Nginx configuration, the Vonage adapter, and unused SMS/voice plan code. Port only reusable logic (CinetPay initialize/verify, email patterns) into the new adapters first.
- **Consequences:** one deployment path (`apps/api` + `apps/web` + worker), one database (PostgreSQL), one provider model.
- **Owner:** engineering.
- **Date:** 2026-12-03.

---

## D-009 — SMS/voice plans, eSIM, proxies, mobile app

- **Status:** `DECIDED`
- **Decision:** out of scope for launch. Do not build `SmsPlan`, `VoicePlan`, `Subscription` (SMS/voice), eSIM, proxy, WhatsApp bot, or a full mobile app.
- **Consequences:** remove unused plan code and Prisma models; keep the door open for a later Phase 11.
- **Owner:** product owner.
- **Date:** 2026-12-03.

---

## D-010 — Provider catalog visibility

- **Status:** `DECIDED`
- **Decision:** a country/service/number is visible only when the provider confirms availability **and** the platform has an enabled price rule, currency, and (for rentals) verified capabilities. No hard-coded fallback inventory.
- **Consequences:** empty catalogs are valid and must show a clear message.
- **Owner:** engineering.
- **Date:** 2026-12-03.

---

## D-011 — Abuse prevention and permitted use

- **Status:** `DECIDED`
- **Decision:** launch with an **acceptable-use policy + automated guardrails + manual review**, not open self-service.
- **Permitted:** receiving one-time verification codes for accounts the customer is entitled to create; renting a number for legitimate inbound SMS.
- **Prohibited:** bulk account creation, spam, fraud, impersonation, sanctions evasion, phishing, adult/gambling platforms where the provider forbids them, resale of numbers.
- **Guardrails (MVP):**
  - Per-customer and per-IP rate limits on order creation (configurable).
  - Daily caps on Instant orders and active rentals per customer.
  - Denominational blocklist of high-risk countries/apps, maintained in admin.
  - Automatic flag + manual-review queue above a spend/volume threshold.
  - New accounts may be limited until a first successful top-up.
  - Suspension and refund rules documented; admin can suspend a customer and release numbers.
- **Why:** OTP platforms attract abuse; payment providers require a credible policy before approval. These controls are cheap to build and easy to relax later.
- **Consequences:**
  - `AbuseFlag`, `RateLimitBucket`, `BlocklistEntry` exist in schema; admin screens to manage them.
  - Order creation goes through a policy service, not direct handler logic.
- **Blocks:** none.
- **Owner:** product owner + legal counsel.
- **Date:** 2026-12-03.

---

## D-012 — Data retention for OTP codes and documents

- **Status:** `DECIDED`
- **Decision:**
  - **OTP codes:** stored encrypted, shown only to the owner, **auto-deleted after 72 hours**; the order keeps only delivery status metadata.
  - **KYC documents:** encrypted, access-logged, retained for the period the provider/legal requires (default **12 months after the rental ends**), then deleted.
  - **Orders/invoices/payments:** retained for accounting (default **10 years**, configurable).
  - **Logs:** no OTP, no document content, no provider key; default **30 days**.
- **Consequences:** scheduled retention jobs; delete requests honored where legally allowed.
- **Blocks:** none.
- **Owner:** product owner + legal counsel.
- **Date:** 2026-12-03.

---

## D-013 — Invoice format and legal mentions

- **Status:** `DECIDED`
- **Decision:** **HTML invoice page + downloadable PDF**, generated server-side from immutable invoice snapshots.
- **Rules:**
  - Sequential invoice numbers per fiscal year (`VN-2026-000001`).
  - The invoice snapshots customer billing details, currency, line items, tax, and provider reference at issue time; never recomputed later.
  - One invoice per successful wallet top-up and per rental period.
  - Legal mentions configurable in admin (company name, VAT ID, address, terms), no code change to change text.
- **Consequences:** invoice generation job on payment capture; PDF renderer; storage of the issued PDF is optional (HTML + snapshot is authoritative).
- **Blocks:** none.
- **Owner:** product owner + finance/legal.
- **Date:** 2026-12-03.

---

## D-014 — Support model

- **Status:** `DECIDED`
- **Decision:** **in-app support tickets + email notifications** for MVP.
- **Rules:**
  - A customer opens a ticket from an order or number detail page; the order/number context is attached automatically.
  - Admin replies from the admin console; the customer is notified by email and in-app.
  - No WhatsApp bot, no live chat, no phone support in MVP.
  - Answer SLA target: **1 business day** (displayed, not enforced by automation).
- **Consequences:** `SupportTicket` + `SupportMessage` models; email templates; an admin queue.
- **Blocks:** none.
- **Owner:** product owner.
- **Date:** 2026-12-03.

---

## D-015 — Hosting and secrets

- **Status:** `DECIDED (defaults; concrete vendor chosen at M6)`
- **Decision:** managed PostgreSQL, managed Redis, S3-compatible object storage, container deployment for `api` / `web` / `worker`, secrets in the platform secret manager.
- **Rules:**
  - `.env` is local only; production secrets never in Git or the image.
  - Daily encrypted database backups with a tested restore.
  - TLS everywhere; HSTS; secure cookies.
  - Provider keys and payment keys are per-environment (sandbox vs production).
- **Blocks:** none (vendor selection is an M6 task, not a code blocker).
- **Owner:** engineering + operations.
- **Date:** 2026-12-03.

## D-016 — Customer-initiated wallet conversion

- **Status:** `SUPERSEDED` (by D-019, 2026-12-22)
- **Decision:** a customer may convert money between their own wallets (EUR/USD/XAF) only through an **explicit** action in the account wallet screen. The platform never converts a balance automatically (no auto-conversion at checkout, at top-up, or on rate change).
  - Rates come from the platform-defined table (`FX_RATES` environment variable, e.g. `USD=1.08,XAF=655.957`) until a rate provider is integrated.
  - The applied rate is recorded: the ledger writes a `CONVERT_OUT` entry on the source wallet and a `CONVERT_IN` entry on the destination wallet sharing the same reference (the idempotency key), plus a `WALLET_CONVERTED` audit entry.
  - Conversion amounts are **floored** (rounded down to the cent) so rounding can never create value.
  - The endpoint is idempotent: replaying the same idempotency key with the same amount returns the original result; reuse with a different amount is rejected.
  - `GET /wallet/rates` exposes the current table; the UI shows a live preview before confirmation.
- **Why:** customers receive and spend in different currencies (provider settlement in XAF vs EUR/USD). Keeping one balance convertible avoids siloed wallets without ever moving money without consent.
- **Consequences:**
  - Rate updates are operational (env change / admin action); no live FX feed in the MVP.
  - Reconciliation must treat the `CONVERT_OUT`/`CONVERT_IN` pair as one movement.
- **Blocks:** none.
- **Owner:** engineering + finance.
- **Date:** 2026-12-10.

## D-017 — Admin-managed provider API keys (encryption at rest) — `DECIDED`

- **Status:** `DECIDED` (implemented)
- **Decision:** an admin interface on the integrations screen lets an operator store provider API keys (PVACodes, DIDWW, CinetPay, Stripe, Brevo, storage). Keys are:
  - **encrypted at rest** with AES-256-GCM using a master key from the environment (`PROVIDER_KEYS_ENCRYPTION_KEY`, 32 bytes base64, same pattern as `MFA_ENCRYPTION_KEY`) — **not hashed**, since the platform must be able to decrypt them to call the providers; stored as `iv.tag.ciphertext` (base64url) in the `ProviderCredential` table;
  - **never returned to the browser**: the admin page shows only `stockée (chiffrée) / variable d'environnement / manquante` and the last-updated timestamp, per AGENTS.md §9;
  - written through an audit entry (`PROVIDER_KEY_ROTATED`, `PROVIDER_KEY_REMOVED`) with no key material in metadata;
  - resolved at runtime **stored credential first, environment variable as fallback**, by `ProviderCredentialsService`; decrypted values live only in process memory and are refreshed on every write, so a rotation applies immediately to the local process (other instances pick it up on restart);
  - exempt from the production boot check for secret variables only — non-secret configuration (URLs, site ids) is still required at boot, so a deployment starts even before keys are entered, and a missing key fails at call time.
- **Why:** avoids manual server access for key rotation and keeps the rule "admin screens show configured/missing/mode — never a secret value".
- **Risks:** a leaked master key unlocks every provider key; the master key therefore lives only in the platform secret manager, never in `.env` in production. Rotating `PROVIDER_KEYS_ENCRYPTION_KEY` makes stored credentials unreadable until re-entered by an admin.
- **Blocks:** none.
- **Owner:** engineering + security.
- **Date:** 2026-12-10.

---

## D-019 — Single wallet with display currency (supersedes D-004, D-016)

- **Status:** `DECIDED` (owner request 2026-12-22)
- **Decision:** each customer has **one single wallet**, not per-currency wallets. The wallet balance is stored in a **base currency** (platform default, configurable via `WALLET_BASE_CURRENCY`, default `EUR`). The customer has a **preferred display currency** (`Customer.preferredCurrency`, already exists from D-016 work). All amounts shown to the customer are **converted** from the base currency to their display currency using **real-time FX rates** from a provider.
  - Deposits in any supported currency are **converted to the base currency** at deposit time and added to the single wallet balance. No separate wallets are created.
  - Orders reserve/capture/release from the single wallet in base currency.
  - The customer can change their display currency at any time; all balances and prices are re-displayed in the new currency.
  - FX rates come from a **real-time rate provider** (e.g., exchangerate-api, fixer.io, or similar). Rates are cached briefly (e.g., 5 minutes) to avoid excessive API calls.
  - The ledger records every movement in **base currency** with the original deposit currency and amount stored as metadata for audit.
- **Supersedes:** D-004 (multi-currency wallets) and D-016 (customer-initiated conversion between wallets).
- **Why:** simplifies the money model — one balance per customer instead of siloed per-currency wallets. The customer thinks in their display currency, not in wallet silos.
- **Consequences:**
  - `Wallet` table: remove `currency` column (or keep as base currency only). One row per customer.
  - `WalletLedger`: entries store base currency amount + original currency/amount metadata.
  - New `FxRateProvider` port with real-time rate fetching and caching.
  - `Customer.preferredCurrency` drives all display conversions.
  - Payment providers still accept their native currencies (CinetPay: XAF, Stripe: EUR/USD); conversion happens server-side at deposit.
  - Pricing: prices are computed in base currency, displayed in customer's display currency.
- **Blocks:** none (but requires schema migration and wallet service rewrite).
- **Owner:** product owner + engineering.
- **Date:** 2026-12-22.

---

## D-018 — PVACodes mock adapter while the provider account is inactive

- **Status:** `DECIDED` (implemented)
- **Decision:** until the PVACodes account is credited/activated (`B-002`), VNumber Instant uses the deterministic `MockInstantAdapter` even when `INTEGRATION_MODE=sandbox` or `live`, via `PVACODES_MODE=mock` (default `real`; `INTEGRATION_MODE=mock` already forces mocks for every provider). DIDWW, Stripe, CinetPay and Brevo stay on their real/sandbox adapters.
- **Why:** owner decision 2026-12-22 — the PVACodes key is rejected ("No user found or api key is inactive"), so sandbox testing of the Instant flow, wallet and admin catalog must not depend on the blocked provider while the rest of the stack is exercised against real sandbox providers. No real PVACodes API call is made while `PVACODES_MODE=mock`.
- **Consequences:** both catalog sync and fulfillment bind `MockInstantAdapter`; the admin integration test endpoint still reports PVACodes key status and must not be treated as an active Instant provider. Switching back to the real adapter is `PVACODES_MODE=real` (or unset) once PVACodes is active; production must not launch with `PVACODES_MODE=mock`.
- **Blocks:** none.
- **Owner:** product owner.
- **Date:** 2026-12-22.
