# Go-live checklist — VNumber MVP launch

> Companion to `docs/MVP_PLAN.md` §9. M6-11 cannot be marked `DONE` by an
> agent: most of its acceptance criteria are physical-world actions (DNS,
> live keys, a real sale, a signature). This checklist separates what the
> codebase already guarantees from what the **owner** must do, in order.

**Legend:** `READY` — verified in code/tests this sprint · `OWNER` — physical
action that only the account holder can perform · `DOCS` — written down, must
be executed by the owner.

---

## 1. Environment and secrets

| Item | Status | Notes |
|---|---|---|
| `.env.example` matches every variable the code reads | READY | Final audit done in M6-10 (cross-check of `process.env.*` and the validated env object). |
| Provider keys live only in server env / secrets manager | OWNER | Fill `PVACODES_API_KEY`, `DIDWW_*`, `CINETPAY_*`, `STRIPE_*`, `BREVO_API_KEY` from the providers' live dashboards in the production secrets store. Never in Git. |
| `INTEGRATION_MODE=live`, `SALES_ENABLED=true` at launch only | OWNER | Sandbox first: `INTEGRATION_MODE=sandbox` + small real top-up, then flip. `salesEnabled` gates order creation. |
| Encryption keys (MFA/OTP/DOCUMENT) generated per environment | OWNER | 32 random bytes Base64 each; distinct per environment. |
| Redis configured (jobs sweep fan-out) | OWNER | `REDIS_URL` required in production per env validation. |

## 2. Infrastructure

| Item | Status | Notes |
|---|---|---|
| DNS + TLS for the web domain and the API host | OWNER | Point the domain, issue certificates, set `WEB_ORIGIN` and `API_PUBLIC_URL` to the final https URLs. Helmet already sends HSTS. |
| Fresh database migrates from zero | READY | `prisma migrate deploy` from an empty DB is the path CI uses on every run; partial unique index covered by `tenant-isolation`/orders tests. |
| Nightly backups configured | DOCS | Set `BACKUP_DIR` (pg_dump required on the host) and execute `docs/RESTORE_RUNBOOK.md` §3; log the drill in §4. **Pending.** |
| Uptime / error monitoring + on-call contact | OWNER | Wire any uptime probe on `GET /api/v1/health` and an error tracker; record the on-call contact here. |
| Status page | OWNER | Decide external (e.g. a managed status page) vs later phase; legal pages already promise no uptime claims. |

## 3. Provider smoke (sandbox → live)

| Item | Status | Notes |
|---|---|---|
| Instant: number → code → capture; no code = refund | READY (mock) | `mock-fulfillment-e2e.test.ts` covers every branch; repeat once against PVACodes **sandbox**, then live. |
| Rental: reserve → DIDWW → conditional KYC → activation → renewal → release | READY (mock) | `rental-fulfillment.test.ts` + `rental-billing.test.ts`; repeat against DIDWW sandbox. |
| DIDWW mobile + SMS capabilities per live country | OWNER | Confirm in the DIDWW portal which countries/SKUs allow SMS; unsellable markets stay hidden behind catalog sync + price rules. |
| CinetPay and Stripe top-ups in sandbox; webhooks replay-safe | READY (mock) | `payment-webhooks.test.ts`, `stripe-payment.test.ts`, `cinetpay` tests; verify one real sandbox payment per provider. |
| Admin integrations panel shows configured/missing only | READY | `admin-integrations.test.ts` + `provider-credentials.test.ts` — no secret value ever leaves the API. Keys may also be stored encrypted from the panel (D-017): `PROVIDER_KEYS_ENCRYPTION_KEY` (32-byte base64) must then live in the secrets manager, since rotating it makes stored credentials unreadable. |

## 4. Launch-day QA

| Item | Status | Notes |
|---|---|---|
| `npm run verify` green | READY | 206/206 API tests, 42 pages (2026-12-09). |
| CI green on `main` and required | OWNER | Push this branch, merge, then mark the workflow as required. First Playwright job run validates the M6-10 specs. |
| Restore drill dated | OWNER | `docs/RESTORE_RUNBOOK.md` §4 — pending. |
| Legal pages reviewed by counsel | OWNER | `/legal/*` ships template texts with an explicit notice; counsel must approve before sales open. |
| Abuse guardrails thresholds reviewed | OWNER | Defaults: 10 orders/h, 20 instant/day, 5 active rentals, manual review at 30/7d. Blocklist is empty — populate `/admin/guardrails` from provider ToS before launch. |
| First small real sale + refund if needed | OWNER | Buy one instant number with a real card, receive the code, then exercise the refund path; record the payment reference here. |
| Support SLA ready | OWNER | `/admin/support` is live; set the 1-business-day rota. |

## 5. Sign-off

- [ ] §9 checklist in `docs/MVP_PLAN.md` ticked and signed by the owner.
- [ ] M6-11 status flipped to `DONE` with the launch commit hash.
- [ ] Post-MVP backlog (`docs/COMPLETE_IMPLEMENTATION_PLAN.md`) prioritised.

**Until every `OWNER` row above is done, production sales stay disabled
(`SALES_ENABLED=false`).**
