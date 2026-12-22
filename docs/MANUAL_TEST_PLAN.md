# VNumber — Manual Test Plan (MVP)

| | |
|---|---|
| **Version** | 1.0 |
| **Date** | 2026-12-10 |
| **Scope** | MVP, tasks M0–M6 (both products: Instant and Rent) |
| **Default environment** | `INTEGRATION_MODE=mock`, local PostgreSQL, email mock adapter, background jobs enabled |
| **Out of scope** | Live PVACodes/DIDWW calls, live Stripe/CinetPay charges, live Brevo delivery, mobile app, eSIM, voice plans (see §2.6) |
| **Companion docs** | `docs/MVP_PLAN.md`, `docs/DECISIONS.md`, `docs/PROVIDER_NOTES.md`, `docs/GO_LIVE_CHECKLIST.md` |

This plan is written to be executed by a human on a running local stack. Every expected result was taken from the code or observed on the local environment while writing it; where a case can only be confirmed by recording the actual value, that is stated explicitly.

### 0.1 Automated coverage (Playwright)

The P0 API-level cases of suites A, C, E, F, G and H are automated in `e2e/specs/` and run green in mock mode (`cd e2e && npx playwright test`):

| Suite | Automated cases | Spec |
|---|---|---|
| A — Auth & sessions | AUTH-01/02/03/04/05/06/07/08/09/10/12/13/14/15/16/17, SEC-08/12 slices | `auth.spec.ts` |
| C — Catalog & wallet | CAT-01/02/04/06, WAL-01/02/03/04/05/08/09/10 | `catalog-wallet.spec.ts` |
| D — Orders | ORD-03/04/05 | `orders.spec.ts` |
| E — Instant | INS-01/02/03/05/11/12/13, SEC-05 slice (ciphertext at rest) | `instant.spec.ts` |
| F — Rental | REN-01/02/04/06/07/09/10 | `rent.spec.ts` |
| G — Admin | ADM-01/03/04/10/15/17/18 | `admin-sec.spec.ts` |
| H — Security | SEC-01/02/03/07/13/14, SEC-04 sweep, SEC-09 | `security.spec.ts`, `admin-sec.spec.ts` |
| I — Notifications & support | NOT-01/02, SUP-04/08 | `notifications-support.spec.ts` |
| Mock-scenario rows | INS-06/07, WAL-06/07, REN-03 | `scenarios/scenarios.spec.ts` (`cd e2e && npm run test:scenarios`; one API restart per scenario) |

The remaining rows (browser-only UX checks, log inspection SEC-06, live-provider rows) stay manual. A human still records the **Result** column; the automation is a regression net, not a substitute for the pass.

**Result markers used below:**

- `✓ auto` — asserted end-to-end by a Playwright spec (commits `f4a5aa3`/`7fdae20` and the P1/P2 automation commit); re-runnable with `cd e2e && npx playwright test` (mock scenarios: `npm run test:scenarios`). Re-tick after every suite change.
- `◐ auto` — the business logic is verified by the suite, but part of the expected result is not: a browser rendering, an email/notification content, a log line, or a resource not covered by the sweep (detailed per row below).
- `☐` — fully manual, including every P1/P2 row not listed above.

**Residuals on the `◐ auto` rows:**

- PUB-01…04 — copy quality, layout, console errors, the 6 other legal slugs.
- CAT-02 — country **switching** in the browser (the FR/BE/DE data is API-verified).
- WAL-01/02 — the wallet cards / top-up form rendering (`/account/wallet` UI).
- WAL-03 — one `WalletLedger` `TOP_UP` row and one `WALLET_TOP_UP` notification are not asserted (credit amount, single `PAID` invoice and idempotency are).
- INS-04 — plaintext OTP absence in **emails, notifications, admin screens and logs** (the DB ciphertext is verified; the UI/admin screens are eyeball work).
- ADM-03 — the suspended customer's **explicit message in the UI** (the API refusal is verified).
- ADM-10 — `POST /admin/guardrails/flags/{id}/resolve` and its audit entry (no OPEN flag exists in a clean run).
- SEC-04 — tickets, documents and KYC cases are not in the automated sweep (order, payment, invoice, number are).
- SEC-05 — same residual as INS-04 (logs/notifications/admin).
- CAT-06 — currency **switching in the browser** (conversion maths and the unsupported-currency refusal are API-verified).
- WAL-07 — the `/account/payment/return` polling UI (the API staying `PENDING` without credit is verified).
- WAL-09 — the French labels, amount/date rendering of the history UI (pagination order is API-verified).
- INS-08/INS-10 — covered by the API unit tests (`apps/api/test/instant-fulfillment.test.ts`), not by e2e: the scenarios runner cannot set `MOCK_SCENARIO=no-code` (it is not an allowed create scenario), and the cancel path is asserted at unit level.
- INS-13 — the counter **reset the next day** (only the refusal at the cap is e2e-verified; the reset needs a day boundary).
- REN-03 — the admin **retry succeeds after unsetting the scenario** and the maximum-5-attempts enforcement (the failure, audit, email and held capture are verified; retrying would need a second API restart with the scenario unset, and the attempt ceiling only triggers on retryable errors).
- REN-11 — the `/account/numbers` **page rendering and empty state** (the owned-list contents after a release are API-verified).
- NOT-01/02 — the header bell, drawer and page rendering (counts, read state, mark-all-read and cross-tenant isolation are API-verified).
- SUP-08 — the input **layout** under extreme values (the bounds and explicit messages are API-verified).
- SEC-14 — the `npm audit --omit=dev` **review and record** step (the secret scan itself runs in the suite).
- SEC-07 — "logged without payload secrets" (log inspection).
- SEC-12 — reset-password neutrality (login enumeration symmetry is verified).
- REL-05 — suite is green locally; the first **CI** run is still pending.

---

## 1. How to use this plan

1. Work top to bottom, suite by suite. Suites B–F depend on setup (§2) and catalog sync (C-01).
2. Record `PASS`, `FAIL`, `BLOCKED` or `N/A` in the **Result** column of each row, with a defect ID for every failure.
3. A case is `PASS` only if **all** its expected results hold, including negative cases.
4. For every failure capture: case ID, URL or endpoint, action performed, expected vs actual, screenshot or `curl` output, browser console/network errors, timestamp, and the Git commit under test (`git rev-parse --short HEAD`).
5. Re-run the **regression suite (R)** after any fix.

### 1.1 Priority

| Priority | Meaning |
|---|---|
| **P0** | Blocks a customer from buying, paying, receiving a number/code, or accessing money data; or is a security/privacy defect |
| **P1** | Wrong behaviour with a workaround, or a broken admin operation |
| **P2** | Cosmetic, copy, or non-blocking friction |

### 1.2 Status legend

| Status | Meaning |
|---|---|
| `PASS` | Expected results observed |
| `FAIL` | At least one expected result not observed (raise a defect) |
| `BLOCKED` | Cannot execute (missing credential, environment gap) — record why |
| `N/A` | Not applicable to this build |

---

## 2. Environment setup

### 2.1 Services and commands

```bash
# 1. Dependencies
npm ci

# 2. Environment (never commit .env)
cp .env.example .env

# 3. Database
docker compose up -d postgres          # or an existing vnumber-postgres container on :5432
npm --workspace @vnumber/api run prisma:migrate:deploy
npm --workspace @vnumber/api run prisma:seed   # seeds SUPER_ADMIN, mock providers, FX, price rules

# 4. Run
npm run dev:api                        # API  -> http://localhost:3000/api/v1
npm run dev:web                        # Web  -> http://localhost:3003 (pinned in apps/web/package.json)
```

### 2.2 Non-negotiable environment rules

| Rule | Why |
|---|---|
| `WEB_ORIGIN` **must** equal the browser origin, `http://localhost:3003` by default | Mutating API calls (POST/PUT/PATCH/DELETE) are rejected with `403 Origine de la requête non autorisée.` when the `Origin` header differs. Reads are not origin-checked. |
| The web dev server must print **3003** | The port is pinned; if it prints another port, another process holds 3003 and every save will fail |
| API must be restarted after changing `.env` | `PORT`, `WEB_ORIGIN` and integration settings are read once at boot; only source changes trigger the watcher |
| `INTEGRATION_MODE=mock` | Exposes the "Paiement simulé" provider and `mock-pvacodes` / `mock-didww` catalogues; no keys needed |
| Provider keys may be stored from `/admin/integrations` (D-017) | Values are encrypted with `PROVIDER_KEYS_ENCRYPTION_KEY` (32-byte base64) before hitting the database; rotating that key makes stored credentials unreadable until an admin re-enters them |
| Never commit `.env` | Contains DB credentials, MFA/OTP/document/provider keys, seed password |

The API logs `CORS accepts browser Origin <origin> only` at boot — that is the fastest way to confirm §2.2.

### 2.3 Accounts

| Account | How to obtain | Purpose |
|---|---|---|
| `admin@vnumber.local` | `prisma:seed` with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from `.env` | `SUPER_ADMIN`; first login forces TOTP enrolment at `/admin-mfa-setup` |
| Customer A | `/register` → verify email (see §2.4) | Happy-path customer |
| Customer B | `/register` with a second address | Cross-tenant isolation checks |
| `SUPPORT` / `ADMIN` staff | no UI to grant global roles — insert with SQL (appendix A.5) | Role-boundary checks |

Each registration creates a `User` (`PENDING_VERIFICATION`), a `Customer`, a `CUSTOMER` membership, and an `account-verify` email. Login is refused until the email link is consumed.

Seed password caveat: `SEED_ADMIN_PASSWORD` is a local-only value. Re-running the seed never changes an existing admin's password hash.

### 2.4 Reading mock emails (verification, reset, notifications)

The mock email adapter writes every message to `EmailOutbox` with the rendered `subject`, `html` and `text` and marks it `SENT`. There is no mailbox UI.

```bash
docker exec vnumber-postgres psql -U vnumber -d vnumber -Atc \
  "select text from \"EmailOutbox\" where recipient='you@example.test' \
   order by \"createdAt\" desc limit 1"
```

Extract the `token=` value from the link and open it, or POST it to `verify-email` / `reset-password` (appendix A.4).

### 2.5 Mock scenarios (failure branches without keys)

`MOCK_SCENARIO` is read by the mock adapters. It cannot be set per request from the browser — **set it in the API process environment and restart `dev:api`**, then unset it.

| `MOCK_SCENARIO` | Applies to | Expected effect |
|---|---|---|
| `success` (default) | all | Normal behaviour |
| `no-code` | instant SMS | Number assigned, code never arrives, instant order stays waiting |
| `timeout` | instant SMS | Provider reports `EXPIRED` for the SMS request |
| `out-of-stock` | instant create, rental search | No number available (instant order fails / rental list empty) |
| `refused` | instant create | Provider refuses the request |
| `rate-limited` | instant create | Provider rate limit |
| `insufficient-balance` | instant create | Provider account has no credit |
| `provider-error` | all adapters | Provider unavailable |
| `payment-failure` | payments | Payment ends `FAILED`, wallet untouched, no invoice |
| `payment-pending` | payments | Payment stays `PENDING`; the return page keeps polling |
| `provisioning-failure` | rental provisioning | Rental provisioning fails and is retried |

### 2.6 Known limitations — mark `BLOCKED`, do not report as defects

| Limitation | Reason |
|---|---|
| Real SMS/OTP from a live provider | No PVACodes credentials (`B-002`); mock always returns code `123456` |
| Real DID availability per country, real SMS inbound | DIDWW sandbox/available-DID enablement unconfirmed (`B-001`, `B-004`) |
| Real card / Mobile Money charge and live refund | Sandbox top-ups do not verify live mode; compliance approval pending (`B-003`, `B-006`, `B-007`) |
| Real email delivery, bounce handling | Not exercised in this plan; mock adapter only (sandbox smoke uses the configured Brevo sender) |
| Provider sandbox response shape for order/release | `B-002` |

### 2.7 Known defects found while writing this plan

| ID | Severity | Description | Evidence |
|---|---|---|---|
| **DEF-01** | P0 | **Resolved 2026-12-16.** **Top-up redirected to a dead host in mock mode.** `POST /payments/top-up` returned `checkoutUrl: https://mock.vnumber.local/checkout/<ref>` and the wallet navigated there. The mock adapter now returns `checkoutUrl: null`, so the wallet calls `POST /payments/{id}/verify` immediately and opens the payment return page; no dead host and no manual workaround. | Original observation 2026-12-10. Verified 2026-12-16 by `payments.test.ts` (`checkoutUrl` null, immediate verify credits once) and `npm run verify` (215/215 API tests). |
| **DEF-02** | P2 | **Support SLA text is not displayed.** D-014 requires a 1-business-day response target to be shown in-app; `/account/support` and the ticket thread show no SLA wording. | `apps/web/src/app/account/support/page.tsx` contains no SLA copy. |
| **DEF-03** | P1 (process) | **API tests write into the development database.** `npm run verify` creates users, invoices, wallets and outbox rows in the database pointed at by `.env`, so dev data mixes with fixtures (observed: `@example.test` / `@e.test` accounts and `VN-2026-000130` invoice numbering). | 131 users, 130 of them test-created, before this plan was written. |
| **DEF-04** | P1 | **No contextual support entry point in the web UI.** D-014 requires opening a ticket from an order or number detail with the context attached. `POST /support` accepts `orderId`/`numberId`, but neither detail page links to support and `/account/support` ignores query parameters, so the context can only be attached by calling the API directly. | Grep of `apps/web/src/app/account/orders/[orderId]/page.tsx`, `.../numbers/[numberId]/page.tsx` and `.../support/page.tsx`; `apps/api/src/support/support.service.ts:55-63`. |

~~Workaround for DEF-01~~ no longer needed: the wallet verifies mock payments automatically and lands on `/account/payment/return`. Appendix A.6 is kept only for scripted API checks.

---

## 3. Test data reference (mock)

| Data | Values |
|---|---|
| Instant countries | `FR`, `BE`, `DE` |
| Instant services (FR) | WhatsApp `0.45 EUR`, Telegram `0.40`, Instagram `0.55`, Google `0.60` |
| Instant services (BE) | WhatsApp `0.50`, Telegram `0.45`, TikTok `0.58` |
| Instant services (DE) | WhatsApp `0.48`, Google `0.62`, Amazon `0.52` |
| Instant numbers | FR `+33639980101…104`, BE `+32460000301…303`, DE `+491510000401…403` |
| Mock SMS code | `123456` (successful SMS scenario) |
| Rental numbers | `+33639980201` (FR, no registration), `+33639980202` (FR, registration required), `+32460000401` (BE), `+491510000501` (DE, registration required) |
| Supported currencies | `EUR`, `XAF`, `USD` (from `SUPPORTED_CURRENCIES`) |
| Seeded FX (source `SEED`) | EUR/XAF 655.957 · USD/EUR 0.9200 · etc. |
| Seeded price rules | FR/BE/DE × INSTANT/RENTAL × EUR/USD/XAF, 25 % markup, 0.10 fixed fee |
| Abuse limits | order velocity 10 / 60 min · daily instant cap 20 · active rental cap 5 · manual-review flag at 30 orders / 7 days (non-blocking: it creates an `AbuseFlag` + audit entry, it does not hold the order) |
| Blocklist kinds | `COUNTRY` (ISO-2) and `APP` only — no email/IP/phone blocklist exists |
| Instant code policy | 10 reveals per 10 min · retention 72 h |
| Invoice numbering | `VN-<fiscal year>-<6 digits>`, gapless per year (existing DB continues its sequence) |
| Legal slugs | `cgv`, `confidentialite`, `cookies`, `mentions-legales`, `remboursements`, `utilisation-acceptable`, `conservation-donnees` |

---

## 4. Test suites

### A. Public site and content (PUB)

Preconditions: web on `:3003`, API on `:3000`, seed applied.

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| PUB-01 | P0 | Home page renders | Open `/` | Header, hero, product explanation for Instant and Rent, pricing/country entry points, footer. No console error other than dev-tool notices. | ◐ auto |
| PUB-02 | P0 | Instant catalog entry | Open `/numbers` | Country selector lists FR/BE/DE once C-01 is done; services update with country; each service shows a customer price. Empty state (before sync) is explicit, not a blank panel. | ◐ auto |
| PUB-03 | P0 | Rental catalog entry | Open `/rent` | Countries FR/BE/DE, numbers with monthly and setup price, SMS/voice capability badges matching §3. | ◐ auto |
| PUB-04 | P1 | Legal pages | Open all 7 slugs from `/legal` | Each page renders with title, updated date, French copy; `generateStaticParams` build list matches the 7 slugs. | ◐ auto |
| PUB-05 | P2 | Unknown route | Open `/does-not-exist` | 404 page in the auth shell ("Page introuvable"), with links back to the home page and to `/account`. | ☐ |
| PUB-06 | P1 | Public copy has no secrets or internals | Search public pages for provider names, keys, `mock.`, prices without tax | No provider secret, no internal host, no OTP. Provider brand names only where the contract allows (see `PROVIDER_NOTES.md`). | ☐ |

### B. Authentication and sessions (AUTH)

Preconditions: clean browser profile, mail inspected via §2.4.

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| AUTH-01 | P0 | Register, verify, log in | `/register` with a valid address and a 12+ character password → open the link from `EmailOutbox` → log in | `Compte créé…`; user `PENDING_VERIFICATION`; link sets `ACTIVE`; login succeeds; landing page is the account area. | ✓ auto |
| AUTH-02 | P0 | Duplicate address | Register the same address again | `409` with `Cette adresse e-mail ne peut pas être utilisée.` No second user, customer or email row. | ✓ auto |
| AUTH-03 | P0 | Weak password | Register with an 11-character password | `400 Champ password invalide.` — no account created. | ✓ auto |
| AUTH-04 | P1 | Register rate limit | Register 3 times for the same address within 24 h, then a 4th | First 3 are processed (or rejected as duplicate); the 4th is rate-limited. Record status code and message. | ✓ auto |
| AUTH-05 | P1 | Verification link reused | Open the verification link a second time | Rejected as invalid/expired; the account stays `ACTIVE`; no second activation audit entry. | ✓ auto |
| AUTH-06 | P0 | Login before verification | Log in with an unverified account | Refused with an explicit message; `resend-verification` sends a new link. | ✓ auto |
| AUTH-07 | P0 | Wrong password | Log in with a wrong password | Generic refusal (no "unknown email" vs "wrong password" distinction); a failed-login audit row is created. | ✓ auto |
| AUTH-08 | P1 | Login rate limit | 5 failed logins for the same email+IP within 15 min, then a correct password | 6th attempt is rate-limited until the window expires. | ✓ auto |
| AUTH-09 | P0 | Password reset | `/forgot-password` → link from outbox → new password → log in | Link works once; old sessions are revoked (`Session.revokedAt` set); new password works, old does not. | ✓ auto |
| AUTH-10 | P1 | Reset link expiry/reuse | Re-open the reset link after use | Rejected; password unchanged. | ✓ auto |
| AUTH-11 | P0 | Session cookies | Inspect `Set-Cookie` after login in DevTools | `HttpOnly`, `SameSite=Lax/Strict`, `Secure` in production, no token in `localStorage`. | ☐ |
| AUTH-12 | P0 | Logout | Click logout, then open `/account` | Cookie cleared, redirected to `/login?next=/account`, back button does not restore the session. | ✓ auto |
| AUTH-13 | P0 | Protected page without session | Open `/account`, `/account/wallet`, `/admin` in a private window | Redirect to login with `next` preserved; no data flash, no 500. | ✓ auto |
| AUTH-14 | P0 | Origin guard on mutations | `curl -X PUT /api/v1/account/billing` with `Origin: http://localhost:3002` and a valid cookie | `403 Origine de la requête non autorisée.` Same request with `Origin: http://localhost:3003` succeeds. | ✓ auto |
| AUTH-15 | P0 | Admin MFA enrolment | Log in as admin → `/admin-mfa-setup` | A TOTP secret is generated and shown **as text (no QR code)**; a valid 6-digit code enables MFA and prints the recovery codes **once**; then `/admin` loads. | ✓ auto |
| AUTH-16 | P0 | Admin MFA enforcement | Log in as admin with a wrong TOTP; then with a recovery code | Wrong code `401 Code MFA invalide.`; recovery code accepted once and invalidated afterwards. | ✓ auto |
| AUTH-17 | P0 | Customer cannot reach admin | Log in as a customer and open `/admin` | Dedicated **Accès restreint** page (no admin shell, nav, dashboard or customers); link back to the account space; `/auth/me` returns no global roles; no admin API call is made. | ✓ auto |
| AUTH-18 | P0 | Login page identifies first | Open `/login` | **No MFA field** is shown. A customer logs in directly. An enrolled admin (password only) is sent to `/admin-mfa`, enters the 6-digit TOTP (or a recovery code) and lands on `/admin`; the short-lived pending session cannot reach admin endpoints before the code. An unenrolled admin goes to `/admin-mfa-setup`. | ◐ auto |
| AUTH-19 | P0 | Single-use link error page | Open a used or expired verification link and a used reset link | Both show an **invalid/expired** error screen (copy + way to request a new link), never the form; the API status check is non-consuming. | ◐ auto |
| AUTH-20 | P1 | Printable recovery codes | After MFA enrolment, use **Imprimer les codes** / browser print | Print preview contains the recovery codes; wordmark, buttons and navigation are hidden. | ☐ |

### C. Catalog synchronisation and browsing (CAT)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| CAT-01 | P0 | Sync both catalogues | Admin → `/admin/catalog` → sync instant, then rental | Sync reports counts; `/numbers` and `/rent` go from empty to the §3 data. This is a prerequisite for every purchase suite. | ✓ auto |
| CAT-02 | P1 | Instant catalog filters | `/numbers`: switch FR → BE → DE | Services match §3 per country; prices refresh; no request storm; previous selection not leaking between countries. | ◐ auto |
| CAT-03 | P1 | Rental catalog capabilities | `/rent`: compare numbers | SMS-inbound and voice badges mirror §3; `registrationRequired` numbers are marked and require KYC. | ☐ |
| CAT-04 | P1 | Disabled item hidden | Admin disables one instant item (`PATCH /admin/catalog/instant/items/:id`) | Item disappears from `/numbers` for customers; existing orders unaffected. | ✓ auto |
| CAT-05 | P2 | Quote consistency | Read the quoted price on `/numbers`, then on the checkout summary | Same amount, same currency, no recalculation drift between pages. | ☐ |
| CAT-06 | P1 | Currency switch | Change display currency where offered (EUR/USD/XAF) | Prices converted from the seeded FX rates; totals remain consistent; unsupported combination is rejected, not shown as 0. | ◐ auto |

### D. Wallet and top-up (WAL)

Preconditions: catalog synced, customer logged in.

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| WAL-01 | P0 | Wallet overview | Open `/account/wallet` on a new account | `EUR`, `XAF`, `USD` cards with `0.00`; no phantom balance. | ◐ auto |
| WAL-02 | P0 | Payment methods | Open the top-up form | Only `Paiement simulé` (mock) with the account's currencies; no Stripe/CinetPay in mock mode. | ◐ auto |
| WAL-03 | P0 | Top-up happy path | Enter `20.00 EUR`, submit (no manual `verify` call) | No redirect to a mock host; the wallet verifies automatically and lands on `/account/payment/return` showing success; exactly one credit of `20.00`, one `WalletLedger` `TOP_UP` entry, one `PAID` invoice, one `WALLET_TOP_UP` notification. DEF-01 resolved. | ✓ auto |
| WAL-04 | P0 | Idempotent verification | Call `POST /payments/{id}/verify` twice | Second call returns the same `SUCCEEDED` payment; balance still `20.00`; still one invoice. | ✓ auto |
| WAL-05 | P1 | Invalid amount | Submit `0`, `-5`, `abc`, more decimals than the currency allows | Client-side refusal, or server `400` with an explicit message; no payment row. | ✓ auto |
| WAL-06 | P0 | Payment failure scenario | Restart API with `MOCK_SCENARIO=payment-failure`, run a top-up | Payment `FAILED`, wallet unchanged, no invoice, failure shown on `/account/payment/return`. | ✓ auto |
| WAL-07 | P1 | Pending payment scenario | Same with `payment-pending` | Payment stays `PENDING`; return page polls and shows a waiting state; no credit until verification succeeds. | ◐ auto |
| WAL-08 | P1 | Ledger integrity | Compare `/account/wallet` with `WalletLedger` rows (appendix A.3) | Sum of `TOP_UP - DEBIT - CAPTURE + REFUND` equals the available balance; no orphan entry. | ✓ auto |
| WAL-09 | P1 | Wallet history | Open the history section | Entries are labelled in French, newest first, with amount, currency and date; pagination works. | ◐ auto |
| WAL-10 | P0 | Cross-tenant privacy | As customer B, request customer A's payment id on `GET /payments/{id}` and `/account/wallet` | `404`/no data; CORS and session do not leak another tenant's amounts. | ✓ auto |
| WAL-11 | P0 | Wallet while logged out | Open `/account/wallet` without a session | Redirect straight to `/login?next=/account/wallet&expired=1`; no login-required placeholder card is rendered. | ◐ auto |
| WAL-12 | P1 | Scenario top-ups in the UI | With `MOCK_SCENARIO=payment-failure` then `payment-pending`, submit a top-up from `/account/wallet` | Failure lands on `/account/payment/return` showing the failed state and the wallet is unchanged; pending stays pending with no credit until verified. | ◐ auto |
| WAL-13 | P1 | Deposit provider list (sandbox) | With Stripe and CinetPay enabled, open `/account/wallet` (and the account payments panel) | **Carte bancaire** (Visa / Mastercard / Amex logos, EUR · USD) and **Mobile Money** (Orange Money / MTN MoMo logos, XAF) are both visible regardless of the selected currency; selecting Mobile Money switches to XAF and reveals the phone field, selecting Carte bancaire switches back to a supported currency. | ☐ |

### E. VNumber Instant (INS)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| INS-01 | P0 | Buy an instant number | `/numbers` → FR → WhatsApp → confirm, pay with wallet | Order `AWAITING_PAYMENT` → `PAID` → `PROVISIONING` → `FULFILLED`; instant order `NUMBER_ASSIGNED`; a number from §3 is shown. | ✓ auto |
| INS-02 | P0 | Receive the code | Wait for the fulfilment sweep (≤ 1 min) or refresh the order page | Instant order reaches `CODE_RECEIVED`; code `123456` is revealed to the owning customer only. | ✓ auto |
| INS-03 | P0 | Reveal limit | Refresh/expand the code more than 10 times in 10 min | Further reveals are refused; the code remains available in the order detail within its 72 h retention. | ✓ auto |
| INS-04 | P0 | Code never exposed elsewhere | Check notification text, emails in outbox, admin order/number screens, API logs | No OTP value anywhere outside the customer's own order view; the code is stored encrypted. | ◐ auto |
| INS-05 | P0 | Insufficient wallet | Empty wallet → buy a number | Explicit "recharge your wallet" state with a link to `/account/wallet`; no order charged, no negative balance. | ✓ auto |
| INS-06 | P1 | Provider out of stock | `MOCK_SCENARIO=out-of-stock` → buy | Order fails with a customer-readable message; no charge kept (see wallet ledger). | ✓ auto |
| INS-07 | P1 | Provider insufficient balance | `MOCK_SCENARIO=insufficient-balance` → buy | Failure surfaced; internal cause not shown to the customer; wallet refunded/capture released once. | ✓ auto |
| INS-08 | P0 | No code → expiry and refund | `MOCK_SCENARIO=no-code` → buy and wait past the provider expiry (20 min) | Instant order `EXPIRED`, order refunded (`REFUNDED`), wallet credited back once, `no-code-refund` email queued. Record timing. | ◐ auto |
| INS-09 | P0 | Order page states | Open `/account/orders/{id}` and `/instant-orders/{id}` at each stage | Loading, waiting, code received, cancelled and expired states are distinct and understandable; no dead ends. | ☐ |
| INS-10 | P1 | Cancel before code | Buy, then cancel from the order page | Order cancelled, number released upstream (`cancelNumber`), refund per policy, audit entry present. | ◐ auto |
| INS-11 | P0 | Cross-tenant access | As customer B open customer A's order/code URLs | `404` (not `403` with data), no code, no phone number. | ✓ auto |
| INS-12 | P1 | Velocity limit | Create more than 10 instant orders within an hour | Limit enforced with an explicit message; no partial charge. | ✓ auto |
| INS-13 | P1 | Daily cap | Attempt to exceed 20 instant orders in a day | Refused at the cap; counter resets the next day. | ◐ auto |
| INS-14 | P2 | Purge of expired codes | After 72 h of retention | Code no longer revealable; order history still readable. | ☐ |

### F. VNumber Rent (REN)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| REN-01 | P0 | Rent a number without registration | `/rent` → `+33639980201` → term 1 month → pay | Order `PROVISIONING` → `FULFILLED`; rental `ACTIVE`; assignment visible on `/account/numbers/{numberId}` with period start/end. | ✓ auto |
| REN-02 | P0 | Registration-required number | Try `+33639980202` | Rental `PENDING_DOCUMENTATION` until KYC is approved; clear explanation and link to `/account/kyc`. | ✓ auto |
| REN-03 | P1 | Provisioning failure and retry | `MOCK_SCENARIO=provisioning-failure` → rent; then admin retry (`POST /admin/orders/{id}/retry-provisioning`) after unsetting the scenario | Failure surfaced and audited; retry succeeds; maximum 5 attempts enforced. | ◐ auto |
| REN-04 | P0 | Renewal flow | Admin/job `rental_billing` near period end, or `POST /orders/{id}/rental/renew` | `PAYMENT_DUE` → payment → new period; `rental-renewed` email; assignment period extended once. | ✓ auto |
| REN-05 | P1 | Grace period | Let a rental reach `PAYMENT_DUE` and do not pay | Reminder 3 days before; grace 7 days; suspension only after grace; no silent release. | ☐ |
| REN-06 | P1 | Cancel and resume | `POST /orders/{id}/rental/cancel` then `.../resume` | Status transitions are consistent; number remains assigned while resumable; audit entries for both. | ✓ auto |
| REN-07 | P1 | Release at end of term | Let the rental expire / admin force-expire | Provider release called (`PATCH` terminated), rental `RELEASED`, assignment ended, `number-released` email. | ✓ auto |
| REN-08 | P1 | Active rental cap | Rent up to the cap (5) then one more | Refused with an explicit message; existing rentals untouched. | ☐ |
| REN-09 | P1 | SMS inbound capability | Open the number detail for a number with SMS inbound | Capability is shown only where the provider confirms it; no promise for numbers without it. | ✓ auto |
| REN-10 | P0 | Cross-tenant access | As customer B open `/account/numbers/{numberId}` of A | `404`, no number, no address, no billing data. | ✓ auto |
| REN-11 | P2 | Number list | `/account/numbers` | Active rentals only, with phone, country, status and next period end; empty state for new accounts. | ◐ auto |

### G. Orders (ORD)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| ORD-01 | P0 | Order list filters | `/account/orders` with status and kind filters, then pagination | Results match the filter; pagination stable; empty state explicit. | ☐ |
| ORD-02 | P0 | Order detail | Open an instant and a rental order | Kind-specific summary, amount, currency, status timeline, linked number, invoice link. No support entry point yet (DEF-04). | ☐ |
| ORD-03 | P1 | Pay later | Create an order, leave checkout, reopen `/checkout/{orderId}` | Order still payable; paying updates the same order (no duplicate charge/order). | ◐ auto |
| ORD-04 | P1 | Cancel unpaid order | Cancel an `AWAITING_PAYMENT` order | Order `CANCELLED`, the creation reservation is released exactly once, no invoice for the order; a repeat cancel is coherent and a late payment is refused. | ✓ auto |
| ORD-05 | P1 | Expire unpaid order | Let `expire_unpaid_orders` run (or admin run the job) | Order `EXPIRED`; a late payment attempt is refused coherently. | ✓ auto |
| ORD-06 | P2 | Order links | Check links on the detail page | Number, invoice, support-with-context links all resolve to the right record. | ☐ |

### H. Invoices (INV)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| INV-01 | P0 | Invoice list | `/account/invoices` | One row per issued invoice with number, date, amount, currency, status. | ☐ |
| INV-02 | P0 | Invoice detail and HTML | Open an invoice, then its HTML document | Snapshot values (billing name, address, VAT, lines) match the purchase; HTML renders with the platform legal mentions. | ☐ |
| INV-03 | P0 | PDF download | Download the PDF | Valid PDF, text-selectable, same number and totals as the HTML; filename contains the invoice number. | ☐ |
| INV-04 | P0 | Gapless numbering | Issue three invoices in the current fiscal year | Sequential `VN-<year>-NNNNNN`, no gap caused by a failure; `InvoiceSequence` advances once per invoice. | ☐ |
| INV-05 | P0 | Immutability | Change the billing profile, then reopen an old invoice | Old invoice keeps its snapshot; only new invoices use the new profile. | ☐ |
| INV-06 | P1 | Legal mentions | Edit legal mentions in admin, then issue a new invoice | Only new invoices carry the change. | ☐ |
| INV-07 | P0 | Cross-tenant | As B request A's invoice id, HTML and PDF | `404` for all three; no partial data. | ☐ |
| INV-08 | P2 | Empty state | New account | Explicit "no invoice yet" copy with a link to the wallet. | ☐ |

### I. Notifications and email (NOT)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| NOT-01 | P1 | Bell and count | Perform a top-up, then check the header bell | Unread count increments; drawer lists the event; opening it marks it read; count decrements. | ◐ auto |
| NOT-02 | P1 | Notification page | `/account/notifications` | List, read/unread, "mark all read"; no other customer's events. | ◐ auto |
| NOT-03 | P0 | Email twin | After a top-up, inspect `EmailOutbox` | One `top-up` email with the invoice number, correct recipient, no secret; status `SENT` via mock adapter. | ☐ |
| NOT-04 | P1 | Delivery retry | Make delivery fail (invalid Brevo key in a scratch process) | Row retried with backoff, `attempts` increments, error redacted, capped at 8 attempts. | ☐ |
| NOT-05 | P1 | Disabled jobs | Run the API with `DISABLE_BACKGROUND_JOBS=true` | Emails stay `PENDING` until `email_outbox` runs manually; no duplicate sends when it does. | ☐ |
| NOT-06 | P0 | No secrets in content | Inspect every template rendered during the run | No OTP, token beyond the intended link, key or document content in `subject`/`html`/`text`. | ☐ |
| NOT-07 | P2 | Deep links | Click a notification/email link | Opens the right page after login, with `next` preserved. | ☐ |
| NOT-08 | P1 | Informational vs actionable | Trigger a welcome notification and an order/top-up notification; inspect the bell, `/account/notifications` and `/account` | Welcome/informational rows are visually quieter and show **no Ouvrir button**; actionable rows keep the accent and the Ouvrir link. The client home page no longer embeds a notifications block. | ◐ auto |

### J. Support tickets (SUP)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| SUP-01 | P0 | Create a ticket | `/account/support` → new ticket with subject and message | `SUP-` reference, status `OPEN`, appears in the customer list, audit entry created. | ☐ |
| SUP-02 | P0 | Contextual ticket | Open an order detail, then a rented number detail, and look for a support entry point | **DEF-04**: the API accepts `orderId`/`numberId` on `POST /support`, but the web UI has no contextual link on order or number detail and `/account/support` ignores context query strings. Record what is actually available. | ☐ |
| SUP-03 | P0 | Reply and reopen | Admin replies (`ANSWERED`), then customer replies | Customer reply reopens the ticket to `OPEN`; admin reply notifies the customer. | ☐ |
| SUP-04 | P1 | Close ticket | Customer closes the ticket, then tries to reply | Status `CLOSED`; closed thread refuses replies with an explicit message (idempotent close). | ✓ auto |
| SUP-05 | P0 | Admin queue | `/admin/support` | Queue with open/answered counts, search by subject/reference/customer, status filter, pagination. | ☐ |
| SUP-06 | P0 | Admin reply side effects | Reply as admin | `SUPPORT_REPLY` in-app notification + `ticket-reply` email row + status `ANSWERED` + audit. | ☐ |
| SUP-07 | P0 | Credential-shaped content blocked | Paste a PEM private key / AWS access key / payment key into a ticket | Submission refused with a safe message; nothing stored or logged. | ☐ |
| SUP-08 | P1 | Long and empty messages | 1 character, 10 000 characters, whitespace only | Bounds enforced with explicit messages; no 500; layout does not break. | ◐ auto |
| SUP-09 | P0 | Cross-tenant | As B open A's ticket id and reply | `404`, no message content, no reply accepted. | ☐ |
| SUP-10 | P1 | Role boundary | `SUPPORT` and `ADMIN` accounts open the queue | Read access confirmed; write actions allowed/refused as designed — record the matrix. | ☐ |
| SUP-11 | P0 | No documents in tickets | Attach/describe a KYC document in a ticket | No document upload path exists in support; document content is never echoed. | ☐ |
| SUP-12 | P2 | SLA copy | Open the support list and thread | **DEF-02**: confirm whether a 1-business-day target is displayed (D-014 requires it). | ☐ |

### K. Billing profile (BIL)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| BIL-01 | P0 | Save a complete profile | `/account/billing` with FR address | Saved, re-rendered from the server, `PUT` succeeds from `:3003`. | ☐ |
| BIL-02 | P1 | Postal-code validation per country | Try FR `75011`, BE `1000`, DE `10115`, NL `1234 AB`, then invalid values | Valid formats accepted; invalid refused with a country-specific message; hint text matches the country. | ☐ |
| BIL-03 | P1 | Optional fields | Save with only the required fields | Accepted; optional fields stay empty rather than becoming `"null"`. | ☐ |
| BIL-04 | P1 | VAT and phone formats | Enter a malformed VAT id and phone | Refused with explicit messages; valid ones accepted. | ☐ |
| BIL-05 | P0 | Snapshot into invoices | Change the profile, then make a purchase | New invoice uses the new profile; previous invoices unchanged. | ☐ |
| BIL-06 | P0 | Tenancy | As B, `GET`/`PUT /account/billing` | Only B's profile is read/written. | ☐ |
| BIL-07 | P2 | Unauthorized state | Open `/account/billing` logged out | Redirect to login, no form data flash. | ☐ |

### L. KYC and documents (KYC)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| KYC-01 | P0 | Requirements | `/account/kyc` | Required document types listed for the customer's country/market; status shown. | ☐ |
| KYC-02 | P0 | Upload JPEG/PNG/PDF | Upload one of each, ≤ 10 MB | Accepted, status `PENDING`, `VerificationCase` created, file stored encrypted, download only for owner/admin. | ☐ |
| KYC-03 | P0 | Reject oversized file | Upload > 10 MB | Refused before storage with an explicit message. | ☐ |
| KYC-04 | P0 | Spoofed MIME | Rename a text/executable file to `.jpg` and upload | Refused (magic-byte signature check), nothing stored. | ☐ |
| KYC-05 | P1 | Admin review approve | `/admin/documents` → approve | Case `APPROVED`, customer notified (`document-approved` email + in-app), rental unblocked. | ☐ |
| KYC-06 | P1 | Admin review reject | Reject with a reason | Case `REJECTED`, reason shown to the customer, resubmission possible. | ☐ |
| KYC-07 | P0 | Document privacy | As B, request A's document id/download/HTML | `404`; no presigned URL leaks; filename/content not in logs. | ☐ |
| KYC-08 | P1 | Admin download audit | Download a document as admin | Authorized download works; an audit entry records actor and document id (no content). | ☐ |
| KYC-09 | P2 | Empty/loading/error states | Open `/account/kyc` with no case, while loading, and with API error | Three distinct states; retry possible. | ☐ |

### M. Admin console (ADM)

Preconditions: admin with TOTP enrolled.

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| ADM-01 | P0 | Overview renders | `/admin` | Metrics (customers, users, numbers, rentals, orders, failed provisioning, open tickets, payments by currency) load without the previous hook-order crash. | ✓ auto |
| ADM-02 | P1 | Markets editor | Edit a country rule as `SUPER_ADMIN` | Save works. Gating: every market field is disabled for non-`SUPER_ADMIN` (`ADMIN`/`SUPPORT` can read only); enabling a market is refused unless the commercial reference **and** the three dates (commercial, regulatory, provider capabilities) are set. | ☐ |
| ADM-03 | P0 | Customers search and suspend | Search by name/email, paginate, suspend and reactivate a customer | Results correct; suspended customer loses write access and sees an explicit message; audit entries for each change. | ◐ auto |
| ADM-04 | P0 | Suspend a user | Suspend a member from the customer row, then reactivate | User status changes; sessions invalidated or refused; `SUPER_ADMIN` cannot be suspended by a non-super admin (button disabled and API refuses). | ✓ auto |
| ADM-05 | P1 | Payments | `/admin/payments` list and detail | Amounts, provider, status, references and failure codes visible; no card data or secrets. | ☐ |
| ADM-06 | P1 | Webhooks | `/admin/webhooks` list, detail, requeue | Payload summary, status, attempts; requeue creates a retry without duplicating the financial effect. | ☐ |
| ADM-07 | P1 | Documents queue | `/admin/documents` | Pending/approved/rejected filters; actions reflected on the customer side. | ☐ |
| ADM-08 | P1 | Support queue | `/admin/support` | See SUP-05/06/10; queue paging and search remain responsive with many tickets. | ☐ |
| ADM-09 | P1 | Catalog & pricing | `/admin/catalog`; `POST /admin/catalog/instant/sync`, `POST /admin/catalog/rental/sync`, `PATCH /admin/catalog/instant/items/{itemId}` | Instant item enable/disable, rental sync, price rule create/update, FX create/expire; customer prices follow the rules. | ☐ |
| ADM-10 | P0 | Guardrails | `/admin/guardrails`; `POST /admin/guardrails/blocklist` (`kind`: `COUNTRY` or `APP`), `DELETE /admin/guardrails/blocklist/{id}`, `POST /admin/guardrails/flags/{id}/resolve` | Only `COUNTRY`/`APP` are valid kinds (anything else is a `400`); a blocked country/app disappears from the customer catalog or refuses the purchase with a non-revealing message; resolving a flag is audited. | ◐ auto |
| ADM-11 | P1 | Integrations | `/admin/integrations` | Each provider shows `mode` and `configured / missing` **without** any secret value; secret variables listed under "Clés gérables ici" show a status badge only; test action reports `ok`/`missing` with the missing variable names only. | ☐ |
| ADM-12 | P1 | Jobs | `/admin/jobs` | Last run, duration, outcome per job; manual run works and is audited. | ☐ |
| ADM-13 | P1 | Legal mentions | Edit platform legal mentions | Saved and applied to newly issued invoices only. | ☐ |
| ADM-14 | P1 | Orders administration | `/admin/orders`; `POST /admin/orders/{id}/force-expire`, `.../force-cancel`, `.../force-refund`, `.../retry-provisioning`, `.../retry-renewal` | Filters, detail, and each action requires confirmation and writes an audit entry; the resulting state matches the action. | ☐ |
| ADM-15 | P0 | Role boundaries | Repeat key actions as `SUPPORT`, `ADMIN`, `SUPER_ADMIN` | Each role gets the intended read/write set; refusals are `403`, never silent success. Record the matrix. | ✓ auto |
| ADM-16 | P0 | No secrets in admin | Inspect every admin screen and its API responses | `configured / missing / mode` only; no key, token, OTP, document content or provider URL with credentials. | ☐ |
| ADM-17 | P0 | Store and rotate a provider key (D-017) | On `/admin/integrations`, as ADMIN, paste a value for a secret (e.g. `PVACODES_API_KEY`), save, then replace it | Input is `type=password` and never echoed back; badge becomes `Stockée (chiffrée) · date`; the integration turns `Configurée` even with the env variable removed; a `PROVIDER_KEY_ROTATED` audit entry contains the variable name, never the value. | ✓ auto |
| ADM-18 | P1 | Remove a stored key; role boundary | As ADMIN click `Retirer` on a stored secret, then open the page as SUPPORT | Badge falls back to `Variable d’environnement` or `manquante`; `PROVIDER_KEY_REMOVED` is audited; SUPPORT sees the secrets block without inputs and its API writes are refused with `403`; deleting an already-absent secret returns an error, not silence. | ✓ auto |

### N. Security and abuse (SEC)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| SEC-01 | P0 | Security headers | `curl -I` the API and the web app | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, HSTS on the API; CSP intentionally off on the API only (invoice HTML). | ✓ auto |
| SEC-02 | P0 | CORS strictness | Preflight `OPTIONS` with `:3003`, then `:3002` | `Access-Control-Allow-Origin` only for the exact `WEB_ORIGIN`; no header for another origin. | ✓ auto |
| SEC-03 | P0 | Body limit | POST a JSON body larger than the API's 256 kB limit | Rejected (`413`) without a stack trace or payload echo. | ✓ auto |
| SEC-04 | P0 | Tenant isolation sweep | For each account-owned id (order, payment, invoice, number, ticket, document, KYC case), request it as another customer | `404` everywhere; run this as a checklist, one row per resource in the notes. | ◐ auto |
| SEC-05 | P0 | OTP at rest | Query `InstantOrder` / `PhoneNumber` rows for a received code | Ciphertext only; no plaintext OTP in DB, logs, notifications or admin. | ◐ auto |
| SEC-06 | P0 | Secret redaction | Force a provider failure and inspect API logs/errors | No `key=`, bearer token, DB URL or encryption key in any line; validation errors stay generic. | ☐ |
| SEC-07 | P0 | Webhook signature | Replay a `POST /payments/webhooks/{provider}` with a bad signature | Rejected, logged without payload secrets, no payment state change. | ◐ auto |
| SEC-08 | P0 | Admin MFA gate | Try any `/admin/*` API call with an admin session before MFA confirmation | Refused; only the MFA setup/confirm endpoints are reachable. | ✓ auto |
| SEC-09 | P0 | Session revocation | Suspend a user, then use their existing cookie | Refused on the next request; no data returned. | ✓ auto |
| SEC-10 | P1 | Abuse guardrails | Exceed velocity/daily/rental caps; block a country or app in admin, then try to buy it; retry | Each guardrail refuses with a safe message; a blocked country/app is absent from the catalog or refused at purchase; flags visible in admin. | ☐ |
| SEC-11 | P1 | Manual review flag | Create enough orders to cross 30 orders / 7 days | An `OPEN` `AbuseFlag` plus an `ABUSE_FLAGGED` audit entry appear; the crossing order is **not** blocked or held (flagging is non-blocking by design). | ☐ |
| SEC-12 | P0 | Enumeration | Probe wrong email on login and on reset | Identical messages and timings; reset always answers neutrally. | ◐ auto |
| SEC-13 | P0 | Seeds and defaults | Check `.env.example`, seed output, README | No real credential; seed refuses to run with `NODE_ENV=production`. | ✓ auto |
| SEC-14 | P1 | Dependency and secret scan | `npm run check:secrets`, `npm audit --omit=dev` | No secret in tracked or unignored files; audit reviewed and recorded. | ◐ auto |

### O. UX, accessibility, responsive (UX)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| UX-01 | P1 | Keyboard only | Tab through `/`, `/numbers`, `/account/wallet`, `/account/support` | Logical order, visible focus, no keyboard trap, skip link where present. | ☐ |
| UX-02 | P1 | Screen-reader semantics | Inspect headings, landmarks, form labels | One `h1` per page, labelled inputs, `aria-current` on the active nav item, errors with `role="alert"`. | ☐ |
| UX-03 | P0 | Mobile layout (390 px) | Repeat the purchase, wallet, support and invoice flows | Bottom nav has 6 items and does not overlap content; safe-area padding respected; no horizontal scroll; tap targets ≥ 44 px. | ☐ |
| UX-04 | P1 | States on every screen | Force loading, empty, error and unauthorized states | Each state has copy and a way forward; no blank screen, no infinite spinner. | ☐ |
| UX-05 | P1 | Long and odd data | Long names, 120-character subjects, emoji, non-Latin, huge amounts | Layout holds; text truncates with ellipsis; no overflow into buttons. | ☐ |
| UX-06 | P2 | Reduced motion | Enable OS "reduce motion" and navigate | Transitions are suppressed or minimal; no animation of layout-critical content. | ☐ |
| UX-07 | P2 | French copy consistency | Read all customer screens | Consistent tone and vocabulary (ticket, portefeuille, numéro, commande); no English leftovers. | ☐ |
| UX-08 | P2 | Zoom 200 % | Browser zoom 200 % | No clipped content, no double scrollbars on forms. | ☐ |
| UX-09 | P1 | Balance-first dashboard and pinned balance | Log in as a customer with a balance; visit `/account`, `/numbers`, `/rent`, `/account/wallet`, `/settings` | `/account` leads with the balance cards and a compact welcome line (no large welcome block, no notifications component); the pinned balance sits in the header on every customer page **except `/settings`**; `/settings` offers a display-currency selector (customer choice, else platform default) and the pinned balance and dashboard follow it. | ☐ |

### P. Jobs, operations and backup (OPS)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| OPS-01 | P0 | Health | `GET /api/v1/health` | `200` with dependency status; no secrets. | ✓ auto |
| OPS-02 | P1 | Job cadence | Watch the API for a few minutes, then `/admin/jobs` (`GET /admin/jobs/status`) | Jobs run every minute; startup run after ~5 s; each run recorded with outcome. Manual run: `POST /admin/jobs/run` (`SUPER_ADMIN`/`ADMIN` only). | ☐ |
| OPS-03 | P1 | Email outbox drain | Insert a due email (or trigger one), run `email_outbox` | Delivered once, `SENT`, `sentAt` set; retries back off and stop at 8 attempts. | ☐ |
| OPS-04 | P1 | Expiry sweep | Leave an unpaid order and an unrevealed code | `expire_unpaid_orders` and `purge_instant_codes` behave per §3; no double refund. | ☐ |
| OPS-05 | P1 | Reconcile | Run `reconcile` | No unexplained drift between payments, wallet ledger and invoices; discrepancies reported. | ☐ |
| OPS-06 | P1 | Backup job | Run `database_backup` | Dump created, path logged, retention applied; no credential in logs. | ☐ |
| OPS-07 | P1 | Restore runbook | Follow `docs/RESTORE_RUNBOOK.md` on a scratch database | Restore succeeds; migrate deploy and app boot succeed against it. | ☐ |
| OPS-08 | P2 | Graceful shutdown | Stop the API | No partial write; leases released or expired; no duplicate processing on restart. | ☐ |

### Q. Release gate (REL)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| REL-01 | P0 | Quality gate | `npm run verify` | Secrets scan, typecheck, lint, API tests and production build all pass; only pre-existing warnings remain. | ☐ |
| REL-02 | P0 | Production build boots | `npm run build`, then start API and web in production mode | Both start with production env; no dev-only route or debug output; `NODE_ENV=production` blocks the seed. | ☐ |
| REL-03 | P0 | Compose stack | `docker compose up -d` with migrations | API healthy, web served on its container port, `WEB_ORIGIN` matching that port, login works. | ☐ |
| REL-04 | P0 | Environment audit | Compare `.env` with `.env.example` | Every variable documented, no secret committed, integration mode explicit. | ☐ |
| REL-05 | P0 | E2E suite | Run the Playwright suite (`e2e/`) | Service-level and browser flows pass on `3100/3101`; no flaky retry masking a failure. | ◐ auto |
| REL-06 | P1 | Legal and go-live checks | Work through `docs/GO_LIVE_CHECKLIST.md` | Ready items ticked; owner items (company details, providers, payment approval) listed as blocked with owners. | ☐ |

### R. Regression suite — recently fixed, re-verify (REG)

| ID | P | Scenario | Steps | Expected | Result |
|---|---|---|---|---|---|
| REG-01 | P0 | Admin overview hook order | Open `/admin` after a full page reload and after a client-side navigation | No "Rendered more hooks than during the previous render"; page renders and the market form is pre-filled for the selected country. | ☐ |
| REG-02 | P2 | Icon | Open any page, watch the network tab | No `404` for `/favicon.ico`; `/icon.svg` served. | ☐ |
| REG-03 | P2 | Scroll warning | Open DevTools console, navigate between pages | No Next.js `scroll-behavior` warning. | ☐ |
| REG-04 | P0 | Origin alignment | Load `/login` and `/register` from `:3003` | Requests carry the accepted origin; login and register both work; from a different port they fail visibly with `403`. | ☐ |
| REG-05 | P1 | Boot log | Restart the API | Log line `CORS accepts browser Origin http://localhost:3003 only`. | ☐ |

---

## 5. Exit criteria

The MVP is manually releasable when:

- All **P0** cases are `PASS`, or `BLOCKED` only by §2.6 limitations with an owner and a date.
- No open P0/P1 defect without a documented workaround.
- Every `BLOCKED` case names the missing credential or environment item.
- `npm run verify` and the E2E suite pass on the commit under test.
- `docs/GO_LIVE_CHECKLIST.md` has no unticked item that is not explicitly assigned to the owner.
- The sign-off table below is complete.

| Role | Name | Date | Commit | Signature |
|---|---|---|---|---|
| Tester | | | | |
| Backend reviewer | | | | |
| Frontend reviewer | | | | |
| Product owner | | | | |

## 6. Run record and defect template

Copy this header into the run log (or the issue tracker) for every execution:

| Field | Value |
|---|---|
| Run ID | `MVPT-<yyyy-mm-dd>-<n>` |
| Commit under test | `git rev-parse --short HEAD` |
| Environment | mock / sandbox — `INTEGRATION_MODE=...` |
| `WEB_ORIGIN` / web port | |
| Database snapshot / seed | |
| Tester | |
| Started / finished | |
| Summary | `PASS: n · FAIL: n · BLOCKED: n · N/A: n` |

Defect record:

```text
ID:            DEF-<nn>
Case:          <suite>-<nn>
Severity:      P0 / P1 / P2
Title:         <one line>
Environment:   <commit, INTEGRATION_MODE, origin>
Preconditions: <account, data, scenario env>
Steps:         1. ... 2. ... 3. ...
Expected:      <from this plan>
Actual:        <what happened>
Evidence:      <screenshot path, curl output, console/network log>
Workaround:    <if any>
Owner / status:<name> / open|fixed|wontfix
```

---

## Appendix A — Verification recipes

### A.1 Health and boot

```bash
curl -sS http://localhost:3000/api/v1/health
# API log must contain: CORS accepts browser Origin http://localhost:3003 only
```

### A.2 Database row counts (context for a run)

```sql
select (select count(*) from "User") users,
       (select count(*) from "Customer") customers,
       (select count(*) from "Order") orders,
       (select count(*) from "InstantOrder") instant_orders,
       (select count(*) from "RentalSubscription") rentals,
       (select count(*) from "Invoice") invoices,
       (select count(*) from "SupportTicket") tickets,
       (select count(*) from "EmailOutbox") emails;
```

### A.3 Wallet ledger and audit

```sql
select type, amount, currency, "createdAt"
from "WalletLedger" order by "createdAt" desc limit 10;

select action, "targetType", "targetId", "createdAt"
from "AuditLog" order by "createdAt" desc limit 20;
```

### A.4 Account helper (register → verify → login → cookie jar)

```bash
EMAIL="qa-$(date +%s)@example.test"; PW='MotDePasseTest!2026'

curl -sS -X POST http://localhost:3000/api/v1/auth/register \
  -H 'Origin: http://localhost:3003' -H 'content-type: application/json' \
  -d "{\"name\":\"QA\",\"email\":\"$EMAIL\",\"password\":\"$PW\"}"

TOKEN=$(docker exec vnumber-postgres psql -U vnumber -d vnumber -Atc \
  "select text from \"EmailOutbox\" where recipient='$EMAIL' and template='account-verify' \
   order by \"createdAt\" desc limit 1" | grep -oE 'token=[A-Za-z0-9_-]+' | cut -d= -f2)

curl -sS -X POST http://localhost:3000/api/v1/auth/verify-email \
  -H 'Origin: http://localhost:3003' -H 'content-type: application/json' -d "{\"token\":\"$TOKEN\"}"

curl -sS -c /tmp/qa-cookie.txt -X POST http://localhost:3000/api/v1/auth/login \
  -H 'Origin: http://localhost:3003' -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\"}"
```

### A.5 Grant a global role (no UI exists)

```sql
insert into "GlobalRoleAssignment" ("userId","roleId")
select u.id, r.id
from "User" u, "Role" r
where u.email = 'staff@example.com' and r.name = 'SUPPORT'
on conflict ("userId","roleId") do nothing;
```

### A.6 Top-up verification by script (historical workaround; DEF-01 resolved)

```bash
PAYMENT_ID=$(curl -sS -b /tmp/qa-cookie.txt -X POST \
  http://localhost:3000/api/v1/payments/top-up \
  -H 'Origin: http://localhost:3003' -H 'content-type: application/json' \
  -d '{"provider":"mock-payment","currency":"EUR","amount":"20"}' \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["payment"]["id"])')

curl -sS -b /tmp/qa-cookie.txt -X POST \
  "http://localhost:3000/api/v1/payments/$PAYMENT_ID/verify" -H 'Origin: http://localhost:3003'
```

Then reload `/account/wallet`: balance `20.00 EUR`, one `PAID` invoice, one `WALLET_TOP_UP` notification.

### A.7 Expected status chains

| Flow | Chain |
|---|---|
| Instant order | `AWAITING_PAYMENT` → `PAID` → `PROVISIONING` → `FULFILLED` (or `FAILED` → `REFUNDED`) |
| Instant number | `PENDING` → `NUMBER_ASSIGNED` → `CODE_RECEIVED` (or `EXPIRED` / `CANCELLED`) |
| Rental | `PENDING_PAYMENT` → `PENDING_DOCUMENTATION` → `PROVISIONING` → `ACTIVE` → `PAYMENT_DUE` → `EXPIRED` → `RELEASED` |
| Payment | `PENDING` → `PROCESSING` → `SUCCEEDED` / `FAILED` / `REFUNDED` |
| Invoice | `ISSUED` → `PAID` (or `VOID`) |
| Support ticket | `OPEN` ⇄ `ANSWERED` → `RESOLVED` → `CLOSED` |
| Document | `PENDING` → `APPROVED` / `REJECTED` / `EXPIRED` |
| Email outbox | `PENDING` → `SENDING` → `SENT` / `FAILED` (max 8 attempts) |

---

## Appendix B — API endpoint reference (prefix `/api/v1`)

All routes below require a session cookie unless marked **public**. Mutating routes also pass `OriginGuard`, so the `Origin` header must be the exact `WEB_ORIGIN`.

| Area | Route | Notes |
|---|---|---|
| Health | `GET /health` | **public** |
| Auth | `POST /auth/register`, `POST /auth/resend-verification`, `POST /auth/verify-email`, `POST /auth/request-password-reset`, `POST /auth/reset-password`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/select-customer` | public except `logout`, `me`, `select-customer`; rate-limited on register/login/reset |
| Auth | `POST /auth/mobile/login` | mobile token exchange (not used by the web app) |
| Admin MFA | `POST /auth/admin-mfa/setup`, `POST /auth/admin-mfa/confirm` | second factor for staff accounts |
| Catalog | `GET /catalog/instant/countries`, `GET /catalog/instant/services`, `GET /catalog/instant/quote` | customer-facing instant catalog |
| Catalog | `GET /catalog/rental/countries`, `GET /catalog/rental/numbers`, `GET /catalog/rental/quote` | customer-facing rental catalog |
| Pricing | `POST /pricing/quote` | price for a selection before ordering |
| Orders | `GET /orders`, `GET /orders/{id}`, `GET /orders/{id}/status` | list, detail, lightweight polling |
| Orders | `POST /orders/instant`, `POST /orders/rental` | create |
| Orders | `POST /orders/{id}/pay`, `POST /orders/{id}/cancel` | pay from wallet, cancel |
| Orders | `POST /orders/{id}/rental/cancel`, `POST /orders/{id}/rental/resume`, `POST /orders/{id}/rental/renew` | rental lifecycle |
| Instant code | `GET /orders/{id}/code/status`, `GET /orders/{id}/code` | reveal is rate-limited (10 / 10 min) |
| Payments | `GET /payments/methods?currency=EUR`, `POST /payments/top-up`, `POST /payments/{id}/verify`, `GET /payments/{id}` | `top-up` returns `checkoutUrl: null` in mock mode; the wallet verifies immediately |
| Payments | `POST /payments/webhooks/{provider}` | **public**, signature-verified |
| Wallet | `GET /wallet`, `GET /wallet/ledger` | balances and history |
| Invoices | `GET /invoices`, `GET /invoices/{id}`, `GET /invoices/{id}/html`, `GET /invoices/{id}/pdf` | owner-scoped |
| Notifications | `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/{id}/read`, `POST /notifications/read-all` | in-app bell |
| Support | `POST /support`, `GET /support`, `GET /support/{id}`, `POST /support/{id}/reply`, `POST /support/{id}/close` | customer tickets |
| Account | `GET /account/summary`, `GET /account/billing`, `PUT /account/billing`, `GET /account/numbers`, `GET /account/numbers/{id}` | dashboard, billing profile, rented numbers |
| Customer | `GET /customer/dashboard` | legacy dashboard alias |
| KYC | `GET /kyc/requirements`, `POST /kyc/cases`, `GET /kyc/status`, `GET /documents`, `POST /documents`, `GET /documents/{id}/download` | document upload/download |
| Admin | `GET /admin/dashboard`, `GET /admin/countries`, `PATCH /admin/countries/{code}` | overview, market gating |
| Admin | `GET /admin/customers`, `PATCH /admin/customers/{id}/status`, `PATCH /admin/users/{id}/status` | suspension |
| Admin | `GET /admin/payments`, `GET /admin/payments/{id}`, `GET /admin/webhooks`, `GET /admin/webhooks/{id}`, `POST /admin/webhooks/{id}/requeue` | finance + webhooks |
| Admin | `GET /admin/integrations/status`, `POST /admin/integrations/{name}/test`, `PUT /admin/integrations/{name}/secrets/{variable}`, `DELETE /admin/integrations/{name}/secrets/{variable}` | `configured / missing` only; D-017 key store/rotate/remove is audited and never returns a value |
| Admin | `GET /admin/guardrails`, `POST /admin/guardrails/blocklist`, `DELETE /admin/guardrails/blocklist/{id}`, `POST /admin/guardrails/flags/{id}/resolve` | `COUNTRY`/`APP` kinds only |
| Admin | `GET /admin/jobs/status`, `POST /admin/jobs/run` | jobs |
| Admin | `GET /admin/catalog/instant`, `POST /admin/catalog/instant/sync`, `PATCH /admin/catalog/instant/items/{id}`, `GET /admin/catalog/rental`, `POST /admin/catalog/rental/sync` | catalog |
| Admin | `GET /admin/pricing/rules`, `POST /admin/pricing/rules`, `PATCH /admin/pricing/rules/{id}`, `GET /admin/pricing/fx`, `POST /admin/pricing/fx`, `POST /admin/pricing/fx/{id}/expire`, `GET /admin/pricing/instant-items`, `GET /admin/pricing/rental-numbers` | pricing |
| Admin | `GET /admin/legal`, `PUT /admin/legal` | invoice legal mentions |
| Admin | `GET /admin/documents`, `GET /admin/documents/{id}/download`, `POST /admin/documents/{id}/approve`, `POST /admin/documents/{id}/reject` | KYC review |
| Admin | `GET /admin/support`, `GET /admin/support/{id}`, `POST /admin/support/{id}/reply`, `POST /admin/support/{id}/status` | support queue |
| Admin | `GET /admin/orders`, `GET /admin/orders/{id}`, `POST /admin/orders/{id}/cancel`, `POST /admin/orders/{id}/retry-provisioning`, `POST /admin/orders/{id}/retry-renewal`, `POST /admin/orders/{id}/force-expire`, `POST /admin/orders/{id}/force-cancel`, `POST /admin/orders/{id}/force-refund` | order operations |

## Appendix C — Background jobs

Every job runs on the one-minute scheduler (first run ~5 s after boot) unless `DISABLE_BACKGROUND_JOBS=true` or `NODE_ENV=test`. Run them all immediately with `POST /admin/jobs/run` (`SUPER_ADMIN`/`ADMIN`); read the last outcome with `GET /admin/jobs/status` or `/admin/jobs`.

| Job | What it does | Manual test that depends on it |
|---|---|---|
| `expire_unpaid_orders` | Expires `AWAITING_PAYMENT` orders past `expiresAt` | ORD-05 |
| `instant_fulfillment` | Provisions paid instant orders, polls the provider for the code with backoff, refunds on expiry | INS-01, INS-02, INS-08 |
| `rental_fulfillment` | Provisions paid rentals, retries failures | REN-01, REN-03 |
| `rental_billing` | Renewal reminders, `PAYMENT_DUE`, grace, suspension | REN-04, REN-05 |
| `purge_instant_codes` | Drops codes past the 72 h retention | INS-14 |
| `email_outbox` | Delivers due `EmailOutbox` rows with lease/backoff, max 8 attempts | NOT-03, NOT-04, OPS-03 |
| `reconcile` | Detects drift between payments, wallet ledger and invoices; reports stale reservations/overdue orders | OPS-05 |
| `database_backup` | Dumps the database, applies retention | OPS-06 |
