# M1 Exit Review — Foundation and Provider Truth

> **Review date:** 2026-12-04
> **Branch:** `working/VNB-1`
> **Reviewer:** VNumber agent
> **Decision:** **M2 may start.** All M1 tasks are `DONE`; the remaining blockers are provider/contractor items that do not stop wallet and payment development in mock mode.

---

## 1. Evidence

| Check | Result | Evidence |
|---|---|---|
| CI on the branch | **Green** | GitHub Actions run `47315311396`, event `pull_request`, branch `working/VNB-1` |
| Local equivalent of CI | **Green** | `npm run verify` exits `0` |
| Secret scan | **Pass** | 148 files checked, no credential shape or forbidden key file |
| Schema tests | **Pass** | 11/11 |
| API tests | **Pass** | 29/29 |
| Typecheck | **Pass** | API and web |
| Lint | **Pass** | ESLint + typescript-eslint |
| Build | **Pass** | Nest API and Next.js web |
| Fresh database | **Pass** | New `vnumber_m1_exit` database created; all 8 migrations applied; database dropped afterwards |

CI workflow: `.github/workflows/ci.yml` (secret scan → install → Prisma generate → migrate deploy → typecheck → lint → tests → build).

---

## 2. Exit criteria

| M1 exit criterion | State | Notes |
|---|---|---|
| Legacy application removed | **Met** | `backend/` and `frontend/` have zero tracked files. CinetPay logic lives in `apps/api/src/integrations/payments/`. |
| One application path | **Met** | Workspace contains `apps/api` and `apps/web` only. `apps/mobile` exists but is outside the npm workspace, not built, and parked until Phase 11. |
| Fresh database migrates from zero | **Met** | All migrations applied to a brand-new database on 2026-12-04. |
| Schema v2 | **Met** | 33 models covering accounts, catalog, orders, wallet, payments, invoices, price rules, FX, documents, support and audit. Partial unique index blocks a second active assignment. |
| Mock mode boots without credentials | **Met** | `INTEGRATION_MODE=mock` never reads a provider key; six mock adapters are wired through `MockIntegrationsModule`. |
| Typed configuration | **Met** | Zod validation, typed frozen config, integration registry, production-only checks that print variable names only. |
| Design system and shells | **Met** | Tokens, 15 primitives, public/auth/customer/admin shells, loading/error/404 states. Light theme by design. |
| CI green | **Met** | See evidence above. Branch protection with the `Verify` check remains an owner repository setting. |
| M1 tasks complete | **Met** | M1-01 … M1-08 are `DONE`. |

---

## 3. M1 task ledger

| Task | Result | Commit |
|---|---|---|
| M1-01 | Legacy removed; CinetPay ported; compose rewritten | `422934d` |
| M1-02 | Vonage, catalog and SMS/voice plans removed | `8a2a117` |
| M1-03 | Schema v2, migrations, partial index, development seed | `75d99f1` |
| M1-04 | Typed environment validation and admin integration status | `1a09ef5` |
| M1-05 | Design tokens, UI primitives and app shells | `07a254a` |
| M1-06 | Mock adapters, deterministic fixtures and scenario tests | `a751049` |
| M1-07 | CI workflow and secret scan gate | `78957d8` |
| M1-08 | This exit review | pending |

---

## 4. What M2 can rely on

- **Money model:** `Wallet` is unique per `(customerId, currency)`; `WalletLedger` has a unique idempotency key; `Payment` has a unique `(provider, providerReference)` pair.
- **Order model:** `Order` is unique by `orderNumber` and `idempotencyKey`; `OrderItem`, `InstantOrder` and `RentalSubscription` are in place.
- **Payments:** `PaymentPort` exists and the mock adapter proves success, failure, pending, refund and webhook branches. CinetPay is ported but not yet bound to the port; M2-03 owns that binding.
- **FX:** `ManualFxAdapter` returns fixed snapshots and fails closed when a pair is missing. `FxRate` records are ready for M3.
- **Testing:** The test runner compiles TypeScript first, then runs `node --test`; tests use a real migrated PostgreSQL database.
- **UI:** `Button`, `Input`, `Field`, `Card`, `Badge`, `Dialog`, `Sheet`, `Tabs`, `Table`, `Toast`, `Skeleton`, `EmptyState` and `Spinner` are available for the wallet screens.

---

## 5. Carried risks and blockers

| ID | Risk | Impact on M2 | Owner |
|---|---|---|---|
| B-001 | DIDWW mobile + SMS availability per country unconfirmed | None for M2; blocks M3-02 and any rental promise | engineering |
| B-002 | PVACodes and DIDWW sandbox credentials unavailable | None for M2 mock work; still blocks M0-04 and real telephony | product/engineering |
| B-003 | Payment-provider approval for the OTP business model | M2 can build and test in mock; real CinetPay/Stripe go-live needs approval | product |
| B-004 | DIDWW available-DID selection may need provider enablement | None for M2; blocks rental inventory in M3 | engineering |

No M1 blocker prevents M2-01 (auth and tenant guard hardening) or M2-02 (wallet ledger).

---

## 6. Deliberate limitations

- The interface is **light-only**. A dark theme would require migrating the legacy landing/admin palette to tokens; it is not claimed as supported.
- Mock adapters are intentionally in-memory. Their counters and outboxes reset when the process restarts; this is acceptable for local and test flows.
- The admin “Tester” action validates configuration presence, not provider connectivity. Real connection tests arrive with each adapter.
- `apps/mobile` is not part of the workspace and is not part of the MVP build.

---

## 7. Decision

**M1 is complete. Start M2-01 (auth, session and tenant guard hardening), then M2-02 (multi-currency wallet and ledger).**

M2 must keep real provider calls behind the ports and continue to run the full flow in `INTEGRATION_MODE=mock` until B-003 and the sandbox credentials are resolved.
