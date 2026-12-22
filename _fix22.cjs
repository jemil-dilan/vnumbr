const fs=require('fs'); const p='docs/MVP_PLAN.md'; let s=fs.readFileSync(p,'utf8');
s=s.replace(`### M4-06 — Order detail, history, and notification feed
- **Backend:** \`GET /orders\`, \`GET /orders/:id\`, \`GET /notifications\` (unread, payload) + mark-read.
- **Frontend:** \`/account\`, \`/account/orders\`, \`/account/orders/:id\` with timeline, receipt, notification history; minimal notification feed.
- **QA:** cross-tenant blocked; status change appears without refresh confusion.
- **Acceptance:** a user can follow an order from creation to final state.
- **Depends on:** M4-04
- **Skill:** \`impeccable\`, \`emil-design-eng\`
- **Status:** \`IN_PROGRESS\` · Owner: agent · Started: 2026-12-07 · Commit: —`,
`### M4-06 — Order detail, history, and notification feed
- **Backend:** \`GET /orders\`, \`GET /orders/:id\`, \`GET /notifications\` (unread, payload) + mark-read.
- **Frontend:** \`/account\`, \`/account/orders\`, \`/account/orders/:id\` with timeline, receipt, notification history; minimal notification feed.
- **QA:** cross-tenant blocked; status change appears without refresh confusion.
- **Acceptance:** a user can follow an order from creation to final state.
- **Depends on:** M4-04
- **Skill:** \`impeccable\`, \`emil-design-eng\`
- **Status:** \`DONE\` · Owner: agent · Completed: 2026-12-07 · Commit: \`1f6bdeb\``);
s=s.replace(`| M4 | 8 | 5 | 0 | 0 |`,`| M4 | 8 | 6 | 0 | 0 |`);
s=s.replace(`| **Total** | **55** | **30** | **0** | **1** |`,`| **Total** | **55** | **31** | **0** | **1** |`);
s=s.replace(`| 2026-12-07 | M4-05 | \`5e15061\` | API typecheck + web build | Added server-truth order status endpoint and /checkout/[orderId] + /checkout/return pages (polling, no URL-param success trust) with wallet/terms/pay UI |`,
`| 2026-12-07 | M4-05 | \`5e15061\` | API typecheck + web build | Added server-truth order status endpoint and /checkout/[orderId] + /checkout/return pages (polling, no URL-param success trust) with wallet/terms/pay UI |
| 2026-12-07 | M4-06 | \`1f6bdeb\` | API typecheck + web build | Added tenant-scoped notifications feed/mark-read, ORDER_PAID notification, and /account/orders(+detail) with timeline/receipt/notification history |`);
s=s.replace(`### M4-07 — Admin order control center
- **Backend:** admin list/detail/force-cancel/force-refund/force-expire with strong audit reason.
- **Frontend:** \`/admin/orders\` list/detail with timeline and actions.
- **QA:** non-admin blocked; audit reason required; state machine enforced.
- **Acceptance:** support can resolve a stuck order safely.
- **Depends on:** M4-04, M2-03
- **Skill:** \`impeccable\`
- **Status:** \`TODO\` · Owner: — · Started: — · Commit: —`,
`### M4-07 — Admin order control center
- **Backend:** admin list/detail/force-cancel/force-refund/force-expire with strong audit reason.
- **Frontend:** \`/admin/orders\` list/detail with timeline and actions.
- **QA:** non-admin blocked; audit reason required; state machine enforced.
- **Acceptance:** support can resolve a stuck order safely.
- **Depends on:** M4-04, M2-03
- **Skill:** \`impeccable\`
- **Status:** \`IN_PROGRESS\` · Owner: agent · Started: 2026-12-07 · Commit: —`);
fs.writeFileSync(p,s); console.log('ok');
