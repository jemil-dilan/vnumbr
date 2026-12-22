# AGENTS.md — VNumber Engineering Protocol

> **Mandatory reading for every AI agent or developer before touching this repository.**
> If you skip this file, you will implement the wrong product, duplicate existing work, or commit secrets.
> Last updated: 2026-12-03

---

## 1. Read-first protocol (mandatory, in this order)

Before writing a single line of code, read:

1. `AGENTS.md` — this file (rules, commit protocol, definition of done).
2. `docs/MVP_PLAN.md` — **the authoritative MVP execution plan and task ledger (M0–M6).**
3. `docs/COMPLETE_IMPLEMENTATION_PLAN.md` — the complete post-MVP roadmap (S0–S10); reference and backlog, **not** the plan to execute first.
4. `docs/PROVIDER_NOTES.md` — verified API contracts for PVACodes and DIDWW.
5. `docs/DECISIONS.md` — open and closed product/architecture decisions.
6. The task you are about to implement, including its **Acceptance** and **Depends on** fields.
7. Every existing file you intend to modify.

If two documents conflict, the priority is:

```
docs/DECISIONS.md  >  docs/MVP_PLAN.md  >  docs/PROVIDER_NOTES.md  >  docs/COMPLETE_IMPLEMENTATION_PLAN.md  >  any other document
```

`docs/COMPLETE_IMPLEMENTATION_PLAN.md` is the **post-MVP** roadmap. Do not start it until the MVP launch checklist in `docs/MVP_PLAN.md` §9 is signed. If an MVP task is not listed there, propose it rather than importing a complete-plan task into the MVP.

`PLAN_TACHES_VNUMBER.txt` and `processus_d_achat_d_un_num_ro_temporaire.md` are **superseded**. Do not use them as implementation instructions. They are archived reference material only.

---

## 2. What VNumber is

VNumber is one platform with **two products**:

| Product | Provider | What the customer buys |
|---|---|---|
| **VNumber Instant** | PVACodes | A temporary number to receive a one-time SMS/OTP code. Pay per delivered code. Auto-expire and refund if no code arrives. |
| **VNumber Rent** | DIDWW | A rented mobile/DID number, with SMS inbound capabilities where the provider confirms them, billed per period and renewable. |

Both products share: accounts, wallet, payments, orders, invoices, notifications, support, admin, audit.

**Do not build SMS/voice plans, eSIM, proxies, WhatsApp bots, or a mobile app before the launch scope is done.** They are explicitly out of scope until Phase 11.

---

## 3. Source of truth

| Concern | Authoritative file |
|---|---|
| MVP sprint order, tasks, acceptance criteria | `docs/MVP_PLAN.md` |
| Post-MVP roadmap, architecture detail, backlog | `docs/COMPLETE_IMPLEMENTATION_PLAN.md` |
| Product/architecture decisions | `docs/DECISIONS.md` |
| Provider endpoints, auth, errors | `docs/PROVIDER_NOTES.md` |
| This protocol | `AGENTS.md` |
| Environment variables | `.env.example` (kept in sync with code) |
| Data model | `apps/api/prisma/schema.prisma` + migrations |

**Never guess a provider endpoint, price, country, or capability.** If it is not in `PROVIDER_NOTES.md` or verified in the provider sandbox, add it to `## 8. Blockers` in `docs/MVP_PLAN.md` and stop.

---

## 4. Work protocol

1. **Pick the next task** in the current sprint, in order, unless the human explicitly assigns another task. Skip nothing without writing a blocker.
2. **Check dependencies.** A task with an unfinished `Depends on` must not be started.
3. **Mark the task `IN_PROGRESS`** in `docs/MVP_PLAN.md` with your name and date before coding.
4. **Load the skills listed for the task** (see §8). Do not load every skill at once.
5. **Implement backend + frontend + tests for the same task.** A task is not "backend done" unless its frontend and acceptance criteria are also done, unless the task explicitly says "backend only".
6. **Run verification** (see §5).
7. **Update the task to `DONE`**, append an entry to the Done Log, and record the commit hash.
8. **Commit** using the protocol in §6.

If you cannot finish, set the task to `BLOCKED`, add a row to `## 8. Blockers` in `docs/MVP_PLAN.md`, and explain what is missing. Do not mark it done.

**Do not reorder sprints, delete tasks, or change scope without owner approval.** If the plan is wrong, propose a change in the Done Log/Blockers and wait for approval.

---

## 5. Definition of Done (DoD)

A task is `DONE` only when **all** of these are true:

- [ ] The task's **Acceptance** criteria are met.
- [ ] Backend implementation is complete (API, service, validation, errors, audit where relevant).
- [ ] Frontend implementation is complete (screen, states, responsive, accessible).
- [ ] Loading, empty, error, and unauthorized states are handled.
- [ ] Unit and/or integration tests are added and passing.
- [ ] `npm run verify` passes (once created in M0-03). Until then run:
  - `npm run typecheck`
  - `npm --workspace @vnumber/api run test`
  - `npm run build`
- [ ] Manual check done in `INTEGRATION_MODE=mock` (and sandbox where the task requires it).
- [ ] No secret, API key, token, OTP code, or document content appears in logs, UI, Git, or the admin.
- [ ] `.env.example` and `docs/PROVIDER_NOTES.md` are updated if the task changes configuration or provider behavior.
- [ ] `docs/MVP_PLAN.md` status, Done Log, and Sprint ledger are updated.
- [ ] A commit exists with the task ID in the message.

---

## 6. Commit protocol (mandatory)

### When to commit
Commit **when the task is done and verified**, not before. One task = one focused commit. If a task genuinely needs two commits (e.g. schema migration then feature), both must reference the task ID.

### Commit message format
```
<type>(<TASK-ID>): <short imperative summary>

- What changed (backend)
- What changed (frontend)
- How it was tested
```

Types: `feat`, `fix`, `chore`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`.

Examples:
```
feat(M3-04): add instant catalog with country and app filters
fix(M5-02): stop double-charging when two pollers see the same code
chore(M1-01): remove legacy backend and frontend from the workspace
docs(M0-01): add agent protocol and MVP execution plan
```

### Before committing
```bash
git status
git diff
npm run verify
```

### Never commit
- `.env`, `.env.*` (except `.env.example`)
- API keys, tokens, private keys, OTP codes, customer documents
- `node_modules/`, `dist/`, `.next/`, `apps/api/src/generated/prisma/`
- Debug logs containing provider URLs with keys

### After committing
Update the task row with the commit hash and append to the Done Log. **Do not amend a commit after marking the task done** unless you are fixing a regression; create a new `fix(TASK-ID)` commit instead.

---

## 7. Status ledger protocol

`docs/MVP_PLAN.md` contains per-task status lines and a sprint ledger. The complete plan uses the same format if you later work on the post-MVP backlog. Use exactly these values:

| Status | Meaning |
|---|---|
| `TODO` | Not started |
| `IN_PROGRESS` | Someone is actively working on it |
| `BLOCKED` | Cannot proceed; blocker recorded |
| `REVIEW` | Implemented, waiting for human review |
| `DONE` | Acceptance met, verified, committed |

Update the line in place:
```markdown
- **Status:** `IN_PROGRESS` · Owner: <name> · Started: 2026-12-03 · Commit: —
```
When done:
```markdown
- **Status:** `DONE` · Owner: <name> · Completed: 2026-12-04 · Commit: `abc1234`
```

Also update the sprint summary table at the top of the plan and add a Done Log row.

---

## 8. Skill protocol

Each task lists the skills to load. Load them at the **start** of the task with the `skill` tool, not all at once.

| Skill | Use it for |
|---|---|
| `deep-research` | Provider/regulatory research, comparing options, writing sourced notes |
| `docs` | Internal documentation, decision records, long-form documents |
| `impeccable` | UI/UX design, redesign, audit, responsive behavior, accessibility, design systems |
| `design-taste-frontend` | Public landing/marketing pages, pricing, anti-generic visual direction |
| `emil-design-eng` | Component interactions: press/hover states, popovers, tooltips, detail polish |
| `animate` | Purposeful motion, transitions, state changes |
| `choreograph` | Multiple elements moving together (entrance, stagger, view swaps) |
| `gestures` | Drag, swipe, sheets, bottom sheets, pull-to-refresh |
| `apple-design` | Fluid, interruptible, physical interactions |
| `mobile-native` | Mobile web/PWA fixes: tap states, 100vh, safe areas, zoom, sticky hover |
| `break-ui` | Worst-case data: long names, missing fields, huge counts, emoji, non-Latin |
| `find-animation-opportunities` | Find places that should animate (read-only proposal) |
| `remove-animations` | Remove motion that hurts speed or has no purpose |
| `animation-performance` | Diagnose jank, choose compositor-friendly properties |
| `animate-expo` | React Native/Expo motion (Phase 11 only) |
| `opencode` | OpenCode configuration, SDK, server, plugins (only if needed) |

**Rule:** design skills are used for frontend tasks; `deep-research` only for provider/regulatory tasks; `opencode` only for tooling tasks. Do not use `design-taste-frontend` on dense admin screens; use `impeccable`.

---

## 9. Secrets and safety

- Provider keys live only in server-side environment variables or a secrets manager.
- **PVACodes puts the API key in the query string.** Never log the full request URL. Redact `key=...` in every logger, error, and audit entry.
- **DIDWW uses short-lived bearer tokens.** Never expose the API key or token to the browser. Cache tokens in memory, never in the database.
- OTP codes are encrypted at rest and shown only to the owning customer for a limited time.
- Customer documents are private, encrypted, and served through authorized endpoints only.
- Admin screens show `configured / missing / mode` — never a secret value.
- If a secret is exposed, stop, rotate it, and record an incident note. Do not commit the fix with the old secret.

---

## 10. Current phase

**MVP, Sprint M0 — Foundation and provider truth.**

All product/architecture decisions in `docs/DECISIONS.md` are `DECIDED`. The complete 91-task roadmap is parked as post-MVP reference.

**Immediate next action:** read `docs/MVP_PLAN.md`, then implement `M0-01` through `M0-05` in order. Do not start M1 or the complete plan before M0 exit.

---

## 11. Quick-start prompt for an AI agent

Copy this at the start of a new session:

```
You are implementing VNumber. Before doing anything:
1. Read AGENTS.md.
2. Read docs/MVP_PLAN.md.
3. Read docs/PROVIDER_NOTES.md.
4. Read docs/DECISIONS.md.
5. Find the first TODO task in the current MVP sprint (or the task I assign).
6. Check its Depends on and Acceptance.
7. Load the skills listed for that task.
8. Implement backend + frontend + tests for that task.
9. Run npm run verify.
10. Update the task status, sprint ledger, and Done Log.
11. Commit with the task ID in the message.
Do not skip steps. Do not invent provider endpoints. Do not commit secrets.
The complete post-MVP plan is docs/COMPLETE_IMPLEMENTATION_PLAN.md — do not execute it yet.
```
