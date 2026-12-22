# Sandbox Testing Workflow — VNumber

> **Purpose:** Step-by-step guide for testing VNumber in `INTEGRATION_MODE=sandbox`.
> **Database:** Fresh (reset 2026-12-20). All migrations applied, seed data loaded.
> **Mode:** `INTEGRATION_MODE=sandbox`, `SALES_ENABLED=true` (test as if live).

---

## 0. Prerequisites

| Item | Status | Action |
|---|---|---|
| Database |  Fresh | Reset done — all tables empty except seed data |
| Admin account |  Created | Email: `admin@vnumber.local` · Password: check terminal output from seed |
| API running |  Start | `npm run dev:api` (port 3000) |
| Web running |  Start | `npm run dev:web` (port 3003) |
| Provider keys |  In `.env` | PVACodes, DIDWW, CinetPay, Stripe, Brevo |
| PVACodes mode | `PVACODES_MODE=mock` in `.env` | D-018: deterministic Instant mock while the PVACodes account is inactive (`B-002`). DIDWW, Stripe, CinetPay and Brevo stay on sandbox. |

---

## 1. Admin Setup (do this first)

### 1.1 Login to Admin
1. Go to `http://localhost:3003/admin`
2. Login with `admin@vnumber.local` + seed password
3. If MFA is enrolled, complete the challenge at `/admin-mfa`

### 1.2 Configure Provider Credentials (D-017)
Go to `/admin/integrations` and verify each provider shows the correct status:

| Provider | Expected Status | Action |
|---|---|---|
| PVACodes | `Variable d'environnement` or `manquante` | If `manquante`, enter key via admin UI |
| DIDWW | `Variable d'environnement` | Verify token mint works |
| CinetPay | `Variable d'environnement` | Verify OAuth login works |
| Stripe | `Variable d'environnement` | Verify API key works |
| Brevo | `Variable d'environnement` | Verify sender is registered |

### 1.3 Sync Catalogs
1. Go to `/admin/catalog`
2. Click **Synchroniser PVACodes** (Instant tab) — succeeds with mock fixtures when `PVACODES_MODE=mock`; with the real adapter it fails until the PVACodes account is credited
3. Click **Synchroniser DIDWW** (Rental tab) — should sync mobile numbers
4. Verify price rules exist for your target countries

### 1.4 Configure FX Rates
1. Go to `/admin/catalog` → FX tab
2. Verify rates exist for EUR↔USD, EUR↔XAF, USD↔XAF
3. Update if needed (seed has placeholder rates)

---

## 2. Customer Flow Tests

### 2.1 Register a Customer Account
1. Go to `http://localhost:3003/register`
2. Create a new customer account
3. Verify email (check Brevo inbox or use mock email adapter)

### 2.2 Wallet Top-Up — CinetPay (XAF / Mobile Money)
1. Login as customer → `/account/wallet`
2. Both providers are shown together: **Carte bancaire** (Visa / Mastercard / Amex logos) and **Mobile Money** (Orange Money / MTN MoMo logos)
3. Select **Mobile Money** (CinetPay) — the currency switches to **XAF** automatically
4. Enter amount (min 100 XAF) and the mobile-money phone number (E.164)
5. Click **Recharger**
6. You should be redirected to CinetPay sandbox payment page (the API must have IPv4 egress; CinetPay rejects this host's IPv6 with code `2011`, so the adapter forces IPv4)
7. Complete payment (use sandbox test credentials)
8. Return to `/account/payment/return` — verify status polls correctly
9. Check wallet balance updated
10. Check ledger shows the top-up entry

**Expected result:** Wallet credited, invoice generated, notification sent.

### 2.3 Wallet Top-Up — Stripe (EUR / Carte bancaire)
1. Login as customer → `/account/wallet`
2. Both providers are shown together; select **Carte bancaire** (Stripe)
3. Choose a supported currency tab (**EUR** or **USD**)
4. Enter amount
5. Click **Recharger**
6. You should be redirected to Stripe Checkout
7. Use test card: `4242 4242 4242 4242`, any future expiry, any CVC
8. Complete payment
9. Return to `/account/payment/return` — verify status
10. Check wallet balance and ledger

**Expected result:** Wallet credited, invoice generated, notification sent.

### 2.4 Wallet Conversion (D-016)
1. Go to `/account/wallet`
2. Use the conversion feature to convert between currencies
3. Verify `CONVERT_OUT` and `CONVERT_IN` ledger entries
4. Verify audit log shows `WALLET_CONVERTED`

---

## 3. Instant Product (PVACodes) — mock until `B-002` is resolved

> **B-002:** PVACodes API key returns "No user found or api key is inactive."
> Until the account is credited, keep `PVACODES_MODE=mock` (D-018): the steps below run against the deterministic mock adapter even in `INTEGRATION_MODE=sandbox`. Switch to `PVACODES_MODE=real` after activation.

### 3.1 Browse Instant Catalog
1. Go to `/numbers` (public catalog)
2. Select a country (FR, BE, DE, US, GB, CI)
3. Verify apps/services are listed with prices
4. Click on an app to see details

### 3.2 Create Instant Order
1. From catalog, click **Obtenir un numéro**
2. Review order summary (server-computed price)
3. Click **Payer** to reserve wallet funds
4. Verify order is created with `AWAITING_PAYMENT` → `PAID` status

### 3.3 Instant Fulfillment
1. After payment, worker should call PVACodes `get_number`
2. Poll `/account/orders/{id}` — status should progress:
   - `NUMBER_ASSIGNED` → number shown
   - `CODE_RECEIVED` → OTP code available
   - `FULFILLED` → code captured, wallet charged
3. Reveal the OTP code (owner-only, rate-limited)
4. Verify code is masked until reveal, countdown timer works

### 3.4 Instant Timeout / Cancel
1. Create an instant order
2. Either wait for 20-min timeout OR click **Annuler**
3. Verify:
   - `cancel_number` called on provider
   - If code arrived during cancel → captured
   - If no code → wallet refunded, order `REFUNDED`

---

## 4. Rental Product (DIDWW)

### 4.1 Browse Rental Catalog
1. Go to `/rent` (public catalog)
2. Select a country
3. Verify mobile numbers are listed with:
   - Capabilities badges (SMS/Voice)
   - Monthly price + setup fee
   - Registration required flag
4. Click a number for detail sheet

### 4.2 Create Rental Order
1. From catalog, click **Réserver**
2. Review order summary
3. If registration required → documents warning shown
4. Click **Payer** to reserve wallet + create reservation
5. Verify `NumberAssignment` created with `RESERVED` status

### 4.3 KYC (if required)
1. If the selected DID group requires registration:
2. Go to `/account/kyc`
3. Upload required documents (ID + address proof)
4. Documents encrypted at rest
5. Admin reviews at `/admin/documents`
6. Approve/reject with reason
7. Activation blocked until approved

### 4.4 Rental Provisioning
1. After payment + KYC approval (if needed):
2. Worker calls DIDWW `POST /v3/orders`
3. Polls order status until `completed`
4. Resolves DID id, configures SMS trunk (if configured)
5. Rental status: `PROVISIONING` → `ACTIVE`
6. Invoice generated, notification sent

### 4.5 Rental Management
1. Go to `/account/numbers`
2. View active rental: number, capabilities, renewal date
3. Test **cancel at period end** flow
4. Test **resume** cancellation
5. Low-balance banner if wallet insufficient for renewal

### 4.6 Rental Renewal
1. Wait for anniversary date (or manually trigger via admin)
2. Worker debits wallet for next period
3. On success: period extended, `RENEWAL` invoice issued
4. On failure: status `PAYMENT_DUE`, admin recovery path

### 4.7 Rental Release
1. Cancel at period end
2. After paid period ends, worker calls `PATCH /v3/dids/{id}` `terminated: true`
3. Number released back to DIDWW

---

## 5. Admin Operations

### 5.1 Dashboard
- Go to `/admin` — verify aggregates:
  - Revenue per currency
  - Orders by status
  - Active rentals
  - Failed provisioning
  - Open tickets

### 5.2 Order Management
- Go to `/admin/orders`
- Filter by product/status
- Open detail drawer
- Test actions: retry provisioning, force expire, cancel, refund

### 5.3 Payment & Webhook Management
- Go to `/admin/payments` — list all top-ups
- Go to `/admin/webhooks` — list webhook events
- Test **requeue** on failed webhook

### 5.4 Catalog Management
- Go to `/admin/catalog`
- Tabs: Rules, FX, Instant, Rental
- Enable/disable countries, apps, numbers
- Create/edit price rules
- Sync providers

### 5.5 Document Review (KYC)
- Go to `/admin/documents`
- Review uploaded KYC documents
- Approve/reject with mandatory reason
- Download documents (authorized endpoint)

### 5.6 Support Tickets
- Go to `/admin/support`
- Reply to customer tickets
- Change status

### 5.7 Guardrails
- Go to `/admin/guardrails`
- Manage blocklist (countries/apps)
- Review abuse flags
- Configure thresholds

### 5.8 Integrations
- Go to `/admin/integrations`
- Store provider keys (D-017)
- Test integration connections
- View configured/missing status

---

## 6. Security & Isolation Tests

### 6.1 Tenant Isolation
1. Create two customer accounts (A and B)
2. As customer A, try to access customer B's:
   - Orders → should 404
   - Wallet → should 404
   - Numbers → should 404
   - Documents → should 404
   - Invoices → should 404

### 6.2 Rate Limits
1. Try creating orders rapidly — should hit velocity limit (429)
2. Try revealing OTP code rapidly — should hit rate limit
3. Try login rapidly — should hit rate limit

### 6.3 Webhook Security
1. Send fake webhook to `/api/v1/payments/webhooks/stripe` — should fail signature
2. Replay a valid webhook — should be idempotent (no double credit)
3. Send webhook with wrong amount — should be rejected

---

## 7. Test Checklist

| # | Test | Status |
|---|---|---|
| 1 | Admin login + MFA | ⬜ |
| 2 | Provider credentials configured | ⬜ |
| 3 | Catalog sync (DIDWW) | ⬜ |
| 4 | Catalog sync (PVACodes mock via `PVACODES_MODE=mock`; real after credit) | ⬜ |
| 5 | Customer registration + email verify | ⬜ |
| 6 | CinetPay top-up (XAF) | ⬜ |
| 7 | Stripe top-up (EUR) | ⬜ |
| 8 | Wallet conversion | ⬜ |
| 9 | Instant catalog browse | ⬜ |
| 10 | Instant order + fulfillment | ⬜ |
| 11 | Instant timeout/cancel/refund | ⬜ |
| 12 | Rental catalog browse | ⬜ |
| 13 | Rental order + KYC | ⬜ |
| 14 | Rental provisioning + activation | ⬜ |
| 15 | Rental renewal | ⬜ |
| 16 | Rental cancel + release | ⬜ |
| 17 | Admin dashboard | ⬜ |
| 18 | Admin order management | ⬜ |
| 19 | Admin document review | ⬜ |
| 20 | Admin support tickets | ⬜ |
| 21 | Tenant isolation | ⬜ |
| 22 | Rate limits | ⬜ |
| 23 | Webhook security | ⬜ |

---

## 8. Known Issues / Blockers

| ID | Issue | Impact |
|---|---|---|
| B-002 | PVACodes key rejected; configured DIDWW API key returned `invalid_client` on 2026-12-22 | Real Instant unavailable until PVACodes is credited (`PVACODES_MODE=mock` keeps Instant testable); regenerate/verify the DIDWW sandbox key before catalog sync |
| B-001 | DIDWW inventory unconfirmed | Rental catalog may be empty |
| B-004 | DIDWW available-DID may need enablement | Rental sync may fail |
| B-006 | CinetPay full flow unverified; egress IP allow-list is IPv4-only | Top-up may not complete; the adapter forces IPv4 (`family: 4`) so the API host needs IPv4 egress |
| B-007 | Stripe charges not enabled | Card payments may fail |

---

## 9. Logs to Watch

```bash
# API logs (look for errors, provider calls, webhook processing)
npm run dev:api

# Check for secret leakage in logs
npm run check:secrets
```

---

*Generated 2026-12-20. Database reset. Ready for sandbox testing.*
