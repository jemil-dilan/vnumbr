# Provider Integration Notes — PVACodes & DIDWW

> **Verified on 2026-12-03 from the providers' public documentation.**
> Re-verify before sandbox/live work and update this file with the date and source.
> This file is authoritative for endpoints and auth. Do not invent endpoints.

---

## 1. PVACodes — VNumber Instant (temporary OTP)

### 1.1 Role in the platform
PVACodes provides one-time numbers for receiving SMS verification codes. The platform is charged **only when a code arrives**. This is why VNumber Instant uses a wallet **reserve → capture on code → release on failure** model.

### 1.2 Base URL and authentication
```
Base:   https://beta.pvacodes.com/app/api.php
Auth:   ?key=<API_KEY>  (query parameter; server-side only)
Action: ?do=<action>    (e.g. `do=get_number`)
Method: GET (POST also works)
```
**Security:** the key is in the URL. Redact `key=...` from all logs and error messages. Never call this endpoint from the browser.

Re-verified on 2026-12-07 against the official OpenAPI document (`https://pvacodes.com/openapi.json`): the action parameter is **`do`**, not `action`.

### 1.3 Response envelope
```json
{
  "status": { "code": "1000", "message": "Success." },
  "data": "…",
  "id": 12345
}
```
- `status.code` `1000` = success.
- `id` is returned by `get_number` and is the `number_id` used for `cancel_number`.
- Other codes: `1001` general, `1002` invalid key, `1003` insufficient balance, `1004` service unavailable, `1005` invalid parameters, `2000` out of stock/bad request, `2001` refused, `2002` not enough balance (proxy), `2003` try again later, `429` rate limited.

### 1.4 Actions used by VNumber Instant

| Action | Purpose | Required params | Response `data` |
|---|---|---|---|
| `check_balance` | Provider balance alert | — | balance string |
| `get_countries` | Countries available | — | array of `{ name }` |
| `get_apps` | Apps and price in a country | `country` | array of `{ name, price }` |
| `get_number` | Order a number | `country`, `app` | number string; `id` = order id |
| `get_sms` | Poll for the code | `country`, `app`, `number` | code string when received |
| `cancel_number` | Cancel before code | `number_id` | empty, or the code if it arrived during cancel |
| `get_history` | Provider order history | optional `country`, `app` | array |

Optional `get_number` parameters: `number` (reuse a previous number), `area_code` (USA only), `mode=rent` + `term=1d|1w|2w|4w` (not used for Instant).

### 1.5 Operational rules
- `get_sms` must be polled, with backoff and a hard timeout. Do not poll in a tight loop.
- `cancel_number` may return a code if it arrived during cancellation. Treat that as `CODE_RECEIVED`, not as a cancellation.
- The platform is charged only when a code arrives; the wallet must reserve funds at order time and capture only on code.
- Handle `429` and `2003` with exponential backoff and jitter.
- The API key must be IP-whitelisted if PVACodes supports it.

### 1.6 Implementation status (M5-01)
- `PvacodesAdapter` (`apps/api/src/integrations/telephony/pvacodes.adapter.ts`) implements `get_countries`, `get_apps`, `check_balance`, `get_number`, `get_sms`, `cancel_number` and `get_history`, and derives `getPrice` from `get_apps`; it is bound to `INSTANT_NUMBER_PORT` in sandbox/live when `PVACODES_MODE=real`. With `PVACODES_MODE=mock` (owner decision D-018, updated 2026-12-22), both the catalog module and the fulfillment module bind `MockInstantAdapter` so Instant works while the PVACodes account is inactive.
- Every provider/HTTP/network failure is mapped to a stable `PvacodesErrorCode` (`INVALID_KEY`, `INSUFFICIENT_BALANCE`, `SERVICE_UNAVAILABLE`, `INVALID_PARAMETERS`, `OUT_OF_STOCK`, `REFUSED`, `RATE_LIMITED`, `PROVIDER_ERROR`, `NOT_CONFIGURED`). `429`, `2003`, `1004` and network failures are marked retryable and use bounded exponential backoff with jitter.
- `get_history` rows are not documented beyond "array"; the adapter normalises only recognised fields (`id`, `number`, `country`, `app`, `code`, `status`, `created_at`) and leaves unknown values `null`/`UNKNOWN` instead of inventing them.
- Provider country names are mapped to ISO-3166-1 alpha-2 through the full country catalog and alias table (`apps/api/src/integrations/telephony/country-catalog.ts` and `country-map.ts`), not only the launch markets. The provider's own country spelling is kept in `countryName`; unknown names are skipped by the sync, never guessed.
- `get_apps` does not return a currency. Until the sandbox confirms it (B-002), the catalogue currency comes from `PVACODES_CATALOG_CURRENCY` (default `EUR`).
- `check_balance` returns an amount without a currency; the adapter returns `currency: null` rather than inventing one.
- A catalogue sync is triggered with `POST /api/v1/admin/catalog/instant/sync`. New rows start disabled; an empty or failed provider response never rewrites or disables the existing catalogue.
- Sandbox verification of the order actions and of the exact `get_history` row shape remains pending under B-002.

### 1.6.1 Fulfillment worker (M5-02)
- `InstantFulfillmentService` (`apps/api/src/fulfillment/instant-fulfillment.service.ts`) calls `get_number` once for a paid order using a leased claim, stores the provider order id and the phone number, and records `NUMBER_ASSIGNED` on the order timeline.
- `get_sms` is polled with backoff `4s → 8s → 16s → 32s → 60s` (capped) until the code arrives or the 20-minute timeout; `429`/`2003` are treated as retryable, while `out of stock`/`refused`/`invalid parameters` fail the order immediately.
- A received code is encrypted with AES-256-GCM (`OTP_ENCRYPTION_KEY`) into `InstantOrder.codeCiphertext`; the `CODE_RECEIVED`/`FULFILLED` transition is a conditional update, so two workers racing on the same order capture exactly once.
- The exact provider rate limit and recommended interval remain unconfirmed (B-002); the worker only reads and never invents them.

### 1.6.2 Code retrieval and retention (M5-03)
- `GET /api/v1/orders/:orderId/code/status` returns availability without the code; it is safe to poll while the order is pending.
- `GET /api/v1/orders/:orderId/code` is owner-only, decrypts the code only for that customer, and rate-limits both per client (`10/min`) and per order (`10` reveals per 10 minutes, counted from the audit log).
- Every reveal writes an `ORDER_CODE_REVEALED` audit row with the order reference only; the plaintext never reaches a log, a notification, an audit row or another tenant.
- A code is retrievable for 72 hours after `codeReceivedAt`. The `purge_instant_codes` job then clears `codeCiphertext` and writes `ORDER_CODE_PURGED`, so an expired code can never be decrypted again.
- Sandbox confirmation of how long PVACodes keeps a code after delivery is still open (B-002); the 72-hour window is a VNumber retention rule, not a provider value.

### 1.6.3 Timeout, cancel, and release (M5-04)
- When the 20-minute window ends, or the customer cancels, the worker calls `cancel_number` once for that provider order.
- If that response contains a code, the code is captured and the wallet charge stands. Otherwise the original wallet capture is refunded with idempotency key `instant-refund:{orderId}` and the order becomes `REFUNDED`.
- A provider error during cancel does not refund. The attempt is retried with the same poll backoff. A second customer cancel after a terminal refund does not call the provider again.
- `GET /api/v1/orders/:orderId/code/status` also returns `phase` (`waiting_number`, `waiting_code`, `code_ready`, `code_expired`, `refunded`, `failed`) for the live page. The code itself stays on `GET /orders/:orderId/code`.

### 1.7 Open questions to confirm with PVACodes support
- Exact rate limits and recommended polling interval.
- Number expiry duration per country/app.
- Whether `get_apps` prices are always EUR, and whether the account currency can differ.
- Whether `get_sms` returns only the code or the full SMS body.
- Exact JSON shape of each `get_history` row (the public docs only say "array").
- Whether a code received after cancellation is billed.
- Reseller/sub-account terms and permitted use cases.
- Sandbox availability and test numbers.

---

## 2. DIDWW — VNumber Rent (rental numbers)

### 2.1 Role in the platform
DIDWW provides DID numbers, coverage search, DID reservations, orders, balance, SMS trunks, and callbacks. VNumber Rent uses DIDWW to rent numbers (prefer `number_type=mobile` where available) with SMS inbound where the account and country support it.

### 2.2 Environments and authentication
```
Sandbox token:  https://auth-sandbox.didww.com/token
Sandbox API:    https://sandbox-api.didww.com/v3
Production token: https://auth.didww.com/token
Production API:   https://api.didww.com/v3
```

**Step 1 — mint an access token**
```http
POST /token
Api-Key: <DIDWW_API_KEY>
Content-Type: application/json

{
  "aud": "api.didww.com",
  "api_version": "2026-11-19",
  "scope": "full"
}
```
Response:
```json
{
  "access_token": "…",
  "token_type": "Bearer",
  "expires_in": 900,
  "aud": ["api.didww.com"],
  "scope": "full",
  "api_version": "2026-11-19"
}
```

**Step 2 — call the API**
```http
GET /v3/countries
Authorization: Bearer <access_token>
Accept: application/vnd.api+json
Content-Type: application/vnd.api+json
```

- Default token lifetime: `900` seconds (request `60`–`3600`).
- Tokens cannot be refreshed; mint a new one before expiry.
- Cache the token in memory; never store it in the database or browser.
- `read` scope allows only GET/HEAD. Use `full` only for provisioning workers.
- API key is used **only** for `POST /token` (and export file download). An `Api-Key` header on normal API calls is refused with `401`.

### 2.3 Coverage flow
```
Country
 ├─ Region
 │  └─ City
 ├─ NANPA Prefix
 └─ DID Group (filter[number_type]=mobile|local|national|toll-free|shared-cost|global)
    └─ Available DID
       └─ DID Reservation
```

Key endpoints:
| Purpose | Endpoint |
|---|---|
| Countries | `GET /v3/countries` |
| Regions | `GET /v3/regions` |
| Cities | `GET /v3/cities` |
| NANPA prefixes | `GET /v3/nanpa_prefixes` |
| DID groups (filter by `number_type`) | `GET /v3/did_groups?filter[number_type]=mobile` |
| Available DIDs (feature access may be required) | `GET /v3/available_dids?…` |
| DID reservations | `/v3/did_reservations` |

Important: Available DID requests are **not enabled by default**. Contact DIDWW support/sales to enable them. DID Groups include the `sku_id` needed to order.

### 2.4 Inventory and provisioning
| Purpose | Endpoint |
|---|---|
| Balance | `GET /v3/balance` |
| Create order | `POST /v3/orders` |
| Get order | `GET /v3/orders/{id}` |
| List purchased DIDs | `GET /v3/dids` |
| Update DID | `PATCH /v3/dids/{id}` |
| Release/delete DID | `DELETE /v3/dids/{id}` (VNumber releases with `PATCH terminated: true`; see §2.9) |
| SMS trunks | `/v3/sms_trunks` |
| SMS trunk groups | `/v3/sms_trunk_groups` |
| Callbacks | per DIDWW callback documentation |

### 2.5 Registration / KYC
DID Groups expose registration requirements (address/identity verification). If a group requires registration:
- Order status becomes `PENDING_DOCUMENTATION`.
- Collect documents, validate, then provision.
- Do not activate a number before the provider accepts the registration.

**VNumber implementation (M5-06):** the flag surfaced by the adapter is
`registrationRequired` on `ProviderNumber` (from the DID group
`needs_registration`). When a selected number has it, a `VerificationCase`
per (customer, country, provider) is opened with the VNumber internal
checklist (`IDENTITY` + `ADDRESS_PROOF`). Documents are encrypted with
AES-256-GCM (`DOCUMENT_ENCRYPTION_KEY`) before storage, reviewed in the
admin, and the KYC gate (`KycService.isSatisfied`) blocks activation until
every required document type has an APPROVED document. Numbers whose group
does not require registration never see a document request. The
provider-side registration submission itself happens at provisioning
(M5-07); until that endpoint is verified in the DIDWW sandbox, activation
gating is local only.

### 2.6 Operational rules
- Mint one token per audience, reuse until expiry, renew in the background.
- Respect `429` and `Retry-After`.
- Verify webhook/callback signatures before processing.
- Never expose the API key or access token to the client.
- Release numbers on cancellation/expiry; never leave a billed DID orphaned.
- Reconcile local rentals against `GET /v3/dids` daily.

### 2.7 Open questions to confirm with DIDWW
- Mobile DID availability per target country (FR, BE, DE, CM, others).
- SMS inbound support on `number_type=mobile` in each target country.
- Whether available DID selection is enabled for the account.
- Registration/KYC requirements per DID group.
- Resale/sub-assignment rights for VNumber customers.
- Whether the account is billed in USD as documented, and whether SKU
  `monthly_price`/`setup_price` already include every applicable fee.
- Callback signing method and retry policy.
- Sandbox test DIDs and order behavior.

### 2.8 Catalogue implementation status — M3-02

Ported in `apps/api/src/integrations/telephony/didww.adapter.ts` against API
`v2026-11-19`. The rental sync is `RentalCatalogSyncService` and writes
`ProviderNumber` rows; it is exposed at `GET/POST /api/v1/admin/catalog/rental`.

Verified from the official API documentation (not yet from the sandbox):

| Concern | Contract used |
|---|---|
| Token | `POST {auth}` with `Api-Key`; body `aud`, `api_version`, `scope: "read"`; token cached in memory only |
| Countries | `GET /v3/countries`; `attributes.iso`, `name`, `prefix`; collection is not paginated |
| Groups | `GET /v3/did_groups?filter[number_type]=mobile&filter[is_available]=true&include=country,stock_keeping_units&page[size]=100` |
| Groups pagination | Follow `links.next` while it stays under the configured `/v3` path (max 50 pages) |
| Available DIDs | `GET /v3/available_dids?filter[did_group.number_type]=mobile&include=did_group.stock_keeping_units`; pagination disabled |
| Prices | Included `stock_keeping_units.monthly_price` and `setup_price`; prefer `channels_included_count = 0`, then lowest monthly price |
| Currency | DIDWW documents inventory prices in **USD**, VAT excluded; `DIDWW_CATALOG_CURRENCY` lets an operator override only if the account contract differs |
| Capabilities | `did_groups.attributes.features` contains `sms_in` / `voice_in`; an absent feature is stored as `false` |
| Registration | `did_groups.meta.needs_registration` |
| Selection | `did_groups.meta.available_dids_enabled`; `meta.is_available` must not be `false` |
| Phone format | `available_dids.attributes.number` is the full international number without `+`; a leading `0` or an invalid length is skipped, never prefixed by guessing a country |

Sync rules:

- Only available mobile DID groups and their returned available DIDs are
  persisted. There is no fallback inventory, no hard-coded country list, and no
  invented number.
- New rows are `AVAILABLE`; `capabilities`, `monthlyCost`, `setupCost`,
  `currency`, `providerSkuId` and `registrationRequired` are snapshots of the
  provider response.
- A successful non-empty sync marks free rows that disappeared `UNAVAILABLE`;
  rows are never deleted. A row linked to a `PhoneNumber` (sold/rented) keeps its
  lifecycle state even if the provider lists it again.
- Empty responses, no mobile group, or `/available_dids` disabled/forbidden
  (B-004) are no-ops with an explicit status; the existing catalogue is kept.
- A provider failure returns `503` and writes no catalogue row.
- The API key and bearer token never reach a log, an audit row, a response, or
  the database.

Still to confirm in sandbox (B-001/B-002/B-004): the presence of relationship
`data` when using `include=country,stock_keeping_units`; real mobile/SMS coverage
per country; that `/available_dids` is enabled for the account; SKU price and
currency values; pagination links in the sandbox environment.

### 2.9 Rental adapter implementation status — M5-05 / M5-07 / M5-08

`DidwwAdapter` now covers the full provisioning and release surface of the
official v2026-11-19 documentation (not yet the sandbox). M5-07 implements
`provisionNumber`, `getProvisionStatus` and `configureInboundSms` by composing
the low-level calls below. M5-08 implements `releaseNumber` as
`PATCH /v3/dids/{id}` with `terminated: true`: DIDWW cancels the DID at the next
billing boundary and keeps the number reserved for the account until then, which
matches VNumber's "release only after the paid period ends" rule. The adapter
does not use `DELETE /v3/dids/{id}` because the documented semantics of
`terminated` (cancel/renew/restore) are the reversible, provider-blessed path.

M5-07 provisioning flow (verified against the docs, sandbox pending):

1. `POST /v3/orders` with one `did_order_items` item pointing at the
   `available_did` the local reservation holds, `billing_cycles_count =
   termMonths`, and the order number as `external_reference_id`. The order needs
   both the DIDWW `available_dids.id` (`providerNumberId`) and the
   `stock_keeping_units.id` (`providerSkuId`); a missing SKU is a local
   `VALIDATION_FAILED`.
2. `GET /v3/orders/{id}` polled until `completed` (or `canceled` → terminal
   `PROVIDER_CANCELED`). Pending orders keep the rental in `PROVISIONING`.
3. The created DID id is resolved with `GET /v3/dids?filter[number]=…` after
   completion; the order item payload does not expose the new DID id directly,
   so a completed order whose DID is not yet listed stays pending.
4. Inbound SMS is routed with `PATCH /v3/dids/{id}` and `sms_trunk` when
   `DIDWW_SMS_TRUNK_ID` is configured and the number advertises inbound SMS.
   A routing failure is logged and audited but never fails the activation.
5. The billing period comes from the order item `billed_from`/`billed_to` when
   present, otherwise `now → now + termMonths`.
6. Release (M5-08) calls `PATCH /v3/dids/{id}` with `terminated: true` only once
   the paid period has ended and the rental is `cancelAtPeriodEnd`. A provider
   error keeps the rental `ACTIVE` with the DID still assigned so a later sweep
   retries; VNumber never releases a paid, non-cancelled number.

Verified from the official API documentation (not yet from the sandbox):

| Concern | Contract used |
|---|---|
| Reservations | `POST /v3/did_reservations` (`available_did` relationship, optional `description`); `GET /v3/did_reservations/{id}?include=available_did`; `DELETE /v3/did_reservations/{id}` → 204. A 403 with `WWW-Authenticate: Bearer error="insufficient_scope"` maps to `FORBIDDEN` |
| Orders | `POST /v3/orders` with `allow_back_ordering: false` by default (VNumber never back-orders), one `did_order_items` item, at most one of `qty` / `did_reservation_id` / `available_did_id`, optional `billing_cycles_count`, `callback_url` + `callback_method`, `external_reference_id` truncated to 100 chars |
| Order status | `pending` / `completed` / `canceled`; anything else is `UNKNOWN`, never invented. Items expose `nrc`, `mrc`, `setup_price`, `monthly_price`, `billed_from`, `billed_to`, `did_group_id` |
| Insufficient balance | A 400 whose first error carries `meta.total_cost` / `meta.available_balance` maps to `INSUFFICIENT_BALANCE` with those values in `details`; the response body is never echoed |
| Order cancel | `DELETE /v3/orders/{id}` → 204 (pending orders only; 422 maps to `VALIDATION_FAILED`) |
| DIDs | `GET /v3/dids` with scalar filters only (`filter[id]`, `filter[number]`, `filter[terminated]`) — the docs give no array syntax, so one value per call. `PATCH /v3/dids/{id}` supports `terminated` (true cancels, false renews/restores), `description`, `billing_cycles_count`, `capacity_limit`, and inbound SMS routing through `sms_trunk` XOR `sms_trunk_group` (both with IDs is a local `VALIDATION_FAILED`; the provider would return 422) |
| Balance | `GET /v3/balance` → `balance`, `credit`, `total_balance` as strings; the currency is not documented, so none is reported |
| SMS trunks | `GET /v3/sms_trunks`; each trunk exposes the provider's own `allow_in` flag and `configuration.type` (`http_out` cannot receive inbound SMS) |
| Callbacks | `verifyWebhook()` checks `X-DIDWW-Signature` = hex HMAC-SHA1 over the normalized callback URL (explicit default port, full original query string) followed by the payload fields sorted case-sensitively and concatenated `name+value`, keyed with `DIDWW_CALLBACK_SECRET`. For `get` callbacks, parameters already present in the configured `callback_url` are excluded from the payload. Verified against the official documentation test vector. Fails closed without a configured secret or missing header |
| Scope | The token scope stays `read` by default (catalogue). Write methods (reservations, orders, DID updates) require scope `full`; the `RentalFulfillmentService` binds `new DidwwAdapter({ scope: 'full' })` in sandbox/live, while catalogue reads keep `read` |

Error mapping adds `INSUFFICIENT_BALANCE` and `VALIDATION_FAILED` (400/422) to
the existing stable codes. A `429` still maps to retryable `RATE_LIMITED` with
`Retry-After`, and 5xx to retryable `PROVIDER_UNAVAILABLE`.

Still to confirm in sandbox (B-001/B-002/B-004): order and reservation response
shapes beyond the documented examples, DID list filter behaviour, real callback
payloads, the `billing_cycles_count` renewal semantics, and that
`PATCH /v3/dids/{id}` with `terminated: true` actually stops billing at the period
boundary and frees the number afterwards.

---

## 3. Payment providers

### 3.1 CinetPay — API v1 (migration 2026-12-18; sandbox initialize verified 2026-12-20; IPv4-only allow-list 2026-12-22)

Source: official CinetPay v1 contracts in `cinetpay/cinetpay-js`,
`cinetpay/cinetpay-python` and `cinetpay/cinetpay-go` (verified 2026-12-18),
implemented in `apps/api/src/integrations/payments/cinetpay.adapter.ts`.
The legacy v2 endpoint (`api-checkout.cinetpay.com/v2`, `apikey` + `site_id`)
is no longer used.

Verified in the sandbox on 2026-12-20 with the configured `sk_test_*` key and
`CINETPAY_API_PASSWORD` (no credential values logged):

- `POST /v1/oauth/login` returned HTTP 200, `code: 200`, `status: "OK"`, a
  bearer `access_token` and `expires_in: 86400`.
- `POST /v1/payment` accepted a 100 XAF payment (including the local
  `localhost` return/notify URLs and `channel: "PUSH"`) and returned `code:
  200`, `status: "OK"`, `payment_url` (host `secure.cinetpay.net`),
  `payment_token`, `notify_token`, `transaction_id`, matching
  `merchant_transaction_id`, and `details: { code: 2001, status: "INITIATED",
  must_be_redirected: true }`.
- `GET /v1/payment/{merchant_transaction_id}` returned HTTP 200 with `code:
  2001`, `status: "INITIATED"`, matching `merchant_transaction_id`, and
  response keys `code`, `merchant_transaction_id`, `status`, `transaction_id`
  and `user` only — confirming `amount`, `currency` and payment date are not
  present in the v1 status response.
- The real `CinetPayAdapter` created an intent (`PENDING`, 27-character `VN…`
  merchant reference, checkout URL present) and verified it through
  `MERCHANT_REFERENCE` binding as `PENDING` with a matching reference.

Verified contract:

- Base URLs: sandbox `https://api.cinetpay.net`, production
  `https://api.cinetpay.co`. The adapter selects sandbox for `sk_test_*` keys
  and production for `sk_live_*` keys; `CINETPAY_BASE_URL` can override it.
- Egress IP allow-list (2026-12-22): the same sandbox credentials succeeded
  with HTTP 200 over IPv4 and returned HTTP 422 / code `2011` `NOT_ALLOWED`
  (`"This Ip is not withlisted"`) over IPv6. The adapter now uses an
  IPv4-bound fetch (`createIpv4Fetch`, `family: 4`) for every CinetPay
  request, including login; injected `fetchImpl` test doubles are unchanged.
  The host running the API needs IPv4 egress to CinetPay.
- `POST /v1/oauth/login` with JSON `{ api_key, api_password }` returns
  `{ code: 200, status: "OK", access_token, token_type: "bearer",
  expires_in }`. The adapter caches the token in memory only (never in the
  database, logs or browser) and refreshes it on code `1003` /
  `EXPIRED_TOKEN`, retrying the request once. Credentials stay out of URLs.
- `POST /v1/payment` (Bearer token) accepts `currency` (`XOF`, `XAF`, `GNF`,
  `CDF`, `USD`), `merchant_transaction_id` (1–30 chars), `amount` (integer
  100–2,500,000), `lang` (`fr`/`en`), `designation`, `client_email`,
  `client_first_name`/`client_last_name` (2–255 chars),
  `success_url`/`failed_url`/`notify_url` (max 120 chars), `channel`
  (`PUSH`/`OTP`/`QRCODE`) and optional `client_phone_number` (E.164). It
  returns `payment_url`, `payment_token`, `notify_token`, `transaction_id`,
  `merchant_transaction_id` and `details`.
- `GET /v1/payment/{identifier}` (Bearer token) accepts a `payment_token`,
  `transaction_id` or `merchant_transaction_id`. VNumber queries it by the
  merchant transaction ID and requires any returned
  `merchant_transaction_id` to match. Documented status values include
  `SUCCESS` (100), `INITIATED` (2001), `PENDING` (2002), `EXPIRED` (2003),
  `OTP_ERROR` (2004), `INSUFFICIENT_BALANCE` (2005), `USER_NOT_FOUND` (2006),
  `USER_IS_BLOCKED` (2007), `OTP_EXPIRED` (2008), `FAILED` (2010) and
  `NOT_ALLOWED` (2011). Errors use `{ code, status, description }`; the
  adapter exposes only the numeric code, never credential material.
- The documented status response body contains `code`, `status`,
  `merchant_transaction_id`, `transaction_id` and `user`; it does **not**
  include `amount`, `currency` or a payment date. VNumber therefore maps a
  local Payment UUID to a deterministic 27-character merchant reference
  (`VN` + 25 base-36 digits, preserving all 128 UUID bits), sends it at
  initialization and requires the exact stored reference back from the status
  query. The wallet layer still requires an exact provider-reported
  amount/currency match for every provider that reports them (Stripe, mock).
  If CinetPay adds amount/currency to the status response, switch the binding
  to `PROVIDER_AMOUNT`.
- Webhooks are JSON `{ notify_token, merchant_transaction_id, transaction_id,
  user }`. They are not HMAC-signed; the adapter parses the merchant
  transaction ID and `PaymentWebhooksService` always re-verifies server-side
  before crediting. Replay protection comes from the unique event ID and the
  wallet idempotency key.

Still not verified in the sandbox (`B-006`):

- Completed payment flow end to end (paid status, return URL and public
  webhook delivery); the current probe stopped at `INITIATED`. The local
  `API_PUBLIC_URL` must be publicly reachable for live notifications.
- Per-currency support. CinetPay v1 documents XOF/XAF/GNF/CDF/USD (not EUR);
  only **XAF** has been exercised in the sandbox. The adapter and provider
  catalog stay XAF-only until another currency is tested and enabled.
- Refunds. No v1 refund endpoint is verified, so `refund()` returns HTTP 501
  and refunds are handled as a manual provider operation plus wallet credit.

### 3.2 Stripe — M2-04 (test-mode checkout and webhook verified 2026-12-22)

Card payments for EUR/USD through Stripe Checkout Sessions (`PaymentIntent` behind the session); server-side retrieval, refund, HMAC-SHA256 webhook signature verification and amount/currency binding.

Verified in test mode on 2026-12-22 (configured test secret key; no credential values logged):

- An enabled webhook endpoint (`checkout.session.completed`, API version `2026-12-16.endive`, test mode) delivered a signed event for a completed, paid EUR Checkout Session (`5.00 EUR`).
- `POST /api/v1/payments/webhooks/stripe` accepted the event, stored it with a valid signature, re-verified the session server-side before crediting, credited the wallet exactly once, and recorded the `PAYMENT_TOPUP_CREDITED_WEBHOOK` audit entry.
- The webhook-first path was missing the top-up invoice and notification. `PaymentWebhooksService.receive()` now issues the `PAID` invoice, sends the `top-up` email best-effort and writes the `WALLET_TOP_UP` notification before marking the payment `SUCCEEDED`; failures mark the webhook `FAILED` for retry, and replay remains idempotent (covered by `payment-webhooks.test.ts`).
- The test account still reports `charges_enabled=false`, `payouts_enabled=false`, `details_submitted=false` with empty capabilities; live mode is therefore not verified (`B-007`).

### 3.3 Rules

- Payment webhooks are verified server-side, idempotent, and replay-safe.
- The browser return URL never marks an order paid.
- Payment confirmations must be bound to the local payment exactly: providers
  that report amount/currency (Stripe, mock) are compared on both; CinetPay v1,
  which does not echo them, must return the exact merchant transaction
  reference stored on the local payment.
- Wallet top-ups and refunds use the same `PaymentPort`.

---

## 3.3 Provider secret sourcing (D-017, implemented 2026-12-10)

Every provider secret (`PVACODES_API_KEY`, `DIDWW_API_KEY`, `CINETPAY_API_KEY`,
`CINETPAY_API_PASSWORD`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`BREVO_API_KEY`, `STORAGE_SECRET_ACCESS_KEY`) can come from two sources,
resolved at call time:

1. **Stored credential** — entered by an ADMIN on `/admin/integrations`,
   encrypted with AES-256-GCM under `PROVIDER_KEYS_ENCRYPTION_KEY` (32-byte
   base64) into the `ProviderCredential` table (`iv.tag.ciphertext`,
   base64url). Decrypted values live only in the API process memory
   (`ProviderCredentialsService`); a rotation applies immediately to the local
   process, other instances pick it up on restart. Values are never returned to
   the browser and never written to logs or audit entries.
2. **Environment variable** — the previous (and fallback) source.

Non-secret configuration (base URLs, site ids, timeouts) always stays in the
environment. In production, secret variables no longer gate the boot; the
payment-provider readiness gate passes when `PROVIDER_KEYS_ENCRYPTION_KEY` is
configured, and a missing key fails at call time.

---

## 4. References

- PVACodes API page: https://pvacodes.com/api/
- PVACodes OpenAPI: https://pvacodes.com/openapi.json
- DIDWW API docs: https://doc.didww.com/api3/
- DIDWW authentication: https://doc.didww.com/api3/2026-11-19/authentication.html
- DIDWW coverage: https://doc.didww.com/api3/2026-11-19/coverage-resources/index.html
- DIDWW DID groups: https://doc.didww.com/api3/2026-11-19/coverage-resources/did-group/index.html
- DIDWW inventory: https://doc.didww.com/api3/2026-11-19/inventory-resources/index.html
