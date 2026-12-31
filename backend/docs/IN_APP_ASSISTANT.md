# AriesForge in-app assistant — Stages 1 to 3 implementation

The customer-facing assistant is separate from the platform-owner assistant under `src/platform/ai/`. Both use the shared `src/common/ai/AnthropicClient`. The customer assistant uses the verified tenant JWT principal and `TenantPrismaService`; the model cannot provide or change a tenant or user id.

## Endpoints

- `GET /api/assistant/status`
- `POST /api/assistant/chat` with `{ "messages": [{ "role": "user", "content": "..." }] }`
- `POST /api/tenant/assistant` with `{ "enabled": true|false }` (OWNER only)
- `PATCH /api/platform/tenants/:id/assistant` with optional `enabled`, `monthlyMessages`, and `note` (platform admin only)

## Stage 1 — foundation and help

- 29 curated, role-filtered help entries with validated screen labels.
- Platform enable/disable and allowance override in the platform console.
- OWNER company-wide switch exposed in the assistant panel and in the main Settings screen.
- First-use privacy acknowledgement; acknowledgement and conversation history are tab-scoped and cleared on sign-out.
- Scripted `window.AF_ASSISTANT_DEMO = true` mode works without a provider key or company-data calls. `window.AF_ASSISTANT_DEMO_OFF = true` previews the owner-off state.
- Monthly usage is reserved atomically per tenant/month. Audit rows contain only counts, tool names and token counts, never prompt or answer text.
- Per-user (default 12/minute) and per-tenant (60/minute) request buckets are enforced by `AssistantRateLimitGuard`, in addition to the global/IP throttler. These buckets are per process, not distributed.

## Stage 2 — read-only business data

The registry in `src/assistant/tools/registry.ts` is the only tool catalogue. Each tool has a JSON schema with `additionalProperties: false`, a hand-written validator, allowed roles and an executor-side role check. No tool accepts `tenantId`.

| Tool | Allowed roles | Behaviour |
|---|---|---|
| `get_sales_summary` | OWNER, ADMIN, MANAGER, ACCOUNTANT | Exact invoice aggregate totals; date range up to 366 days; grouping by day, month or branch |
| `list_invoices` | OWNER, ADMIN, MANAGER, ACCOUNTANT | Bounded invoice search by status, customer name and date; excludes customer contact data |
| `get_low_stock` | All tenant roles | Zero/negative stock from grouped stock movements; product/warehouse totals |
| `get_stock_item` | All tenant roles | Product stock by warehouse plus recent movements |
| `list_suppliers_due` | OWNER, ADMIN, ACCOUNTANT | Approved/part-paid supplier invoices due by the requested horizon; base-currency outstanding subtracts stored base-currency payment amounts |
| `get_branch_overview` | OWNER, ADMIN, MANAGER | Branch, warehouse, invoice and active-employee counts only |

Every business query runs through `TenantPrismaService.run` using the verified JWT tenant and also applies an explicit `tenantId` predicate. Tool outputs are wrapped as untrusted data and include record references. Results are capped; truncation is stated. The assistant is read-only: no tool writes business data, sends messages or makes payments.

## Stage 3 — finance review

Finance tools are available only to `OWNER`, `ADMIN` and `ACCOUNTANT`:

- `run_finance_checks` — deterministic checks with findings and a coverage object.
- `get_trial_balance`, `get_balance_sheet`, `get_income_statement` — server-calculated base-currency statements.
- `compare_periods` — ranked drivers by account, branch, product, customer or supplier where the source data supports the dimension.
- `trace_account_balance`, `trace_journal_entry` — journal lines, exchange rates, record references and poster/audit details where available.
- `list_reconciliation_gaps` — bank gaps are listed; receivables/payables/inventory explicitly report unavailable mappings when the schema cannot support a reliable comparison.

Money is summed using integer micros (`BigInt`) rather than binary floating point. Results are bounded, and the repository refuses oversized review sets rather than reporting partial totals as complete. The UI groups findings by severity, shows evidence and “Why this matters”, and lists skipped checks above the findings. The assistant calls this a review aid, not an audit.

The 19-check catalogue and its limitations are documented in `../../docs/ASSISTANT_STAGE1_CONTINUATION_REPORT.md`. In brief, the current schema cannot safely support closed-period checks, AR/AP control reconciliation, inventory control reconciliation, historical tax validation, margin outliers across currencies, or manual-only round-number detection. These checks are skipped with reasons. Balance-sheet equation checks use calendar-year-to-date earnings and are skipped if prior-year P&L balances remain open. Bank reconciliation is skipped when no bank transactions have been imported. Heuristics (30-day backdating, three-day duplicate windows, branch-local off-hours, and 50% FX jumps) are review signals, not proof of an error.

## Frontend

The standalone `js/modules-assistant.js` module uses the authenticated NestJS client, safe DOM text nodes, role-aware suggestions, usage meter, retry restoration, sessionStorage-only conversation history, first-use privacy notice, reference chips and severity-grouped finance review cards. `python3 tools/assistant-e2e.py` is the browser test for mobile/desktop, light/dark, finance cards, horizontal overflow, composer position, owner-off and expired-session behaviour; it requires Playwright Chromium.

Reference chips navigate to the related app module and dispatch `ariesforge:assistant-reference-open` with the exact record id. The current legacy frontend still has a separate browser-local record store, so a cross-store deep-link into a specific Nest record is not yet guaranteed.

## Configuration

Set `ANTHROPIC_API_KEY` on the API server. An empty key disables both assistants. `ASSISTANT_MODEL` defaults to `claude-sonnet-5-5`; the shared client honours `PLATFORM_AI_MODEL` first and falls back to `ASSISTANT_MODEL`. Monthly allowance defaults are Lite 0, Standard 300, Full 1500; `ASSISTANT_MONTHLY_*` values override these defaults, and `assistantMonthlyMessages` overrides the edition allowance for an individual tenant. `ASSISTANT_USER_RATE_PER_MIN` defaults to 12.

## Verification limits

- Backend behaviour suite: 107 passing tests. Frontend suite: 193 passing tests. Frontend build and syntax/CSP checks pass.
- `nest build` is not verified because the Nest CLI is absent in this environment. Prisma validation/generation is not verified because the Prisma executable/dependency tree is unavailable.
- No live PostgreSQL migration or RLS test, live Anthropic call, or real-company finance review was run. A strict TypeScript check of the finance engine/repository/registry passed with temporary external framework type stubs; the full Nest build remains unverified.
- Browser E2E could not run because Playwright Chromium is not installed.
- The in-memory per-user/per-tenant rate buckets are not distributed across multiple API replicas.

## Stage 4 — correcting journal proposals (implementation pending production verification)

The tenant assistant has one write-adjacent capability: `propose_correcting_entry`. It is exposed only to OWNER, ADMIN and ACCOUNTANT and is intended only for an explicit user request. It creates a pending proposal, not a journal posting. The model cannot approve or post.

Proposal review endpoints are tenant-authenticated and role-gated:
- `GET /api/assistant/journal-proposals`
- `POST /api/assistant/journal-proposals/:id/approve`
- `POST /api/assistant/journal-proposals/:id/reject`

Proposals expire after 30 minutes. Approval requires a different eligible user from the proposer and uses a conditional pending-to-approved transition. Approval, journal draft creation, proposal linkage and audit records share one tenant transaction. The journal is created through the shared accounting journal validation path and remains `DRAFT`; ordinary accounting posting is a separate action. Expiry is recorded in the tenant audit log. Prompt and answer text are not stored.

The proposal table is part of the generated-baseline source of truth and is included in the reviewed RLS template. Stage 4 automated tests cover the schema, roles, separation of duties, expiry, single-use claim, audit wiring, tenant-guarded routes and draft-only behavior. Full NestJS/Prisma validation and live PostgreSQL/RLS integration remain release gates; do not enable this feature in production until those checks pass.

### Approver rule and validation

- A proposal is refused at creation if the company has no other active OWNER, ADMIN or ACCOUNTANT, because the proposer cannot approve their own proposal. One-person companies post corrections through the normal accounting screen, or add a second approver first.
- Proposals and real journals share one validation path, `AccountingService.prepareJournal` (branch, active accounts, effective FX, balanced non-zero base totals), so the two cannot drift.
- Approving an expired proposal is audited as `ASSISTANT_JOURNAL_PROPOSAL_EXPIRED`, not `..._APPROVED`.
