# AriesForge backend security

Role/permission matrix, tenant-isolation invariants and HTTP-perimeter configuration.


---

## Who can do what

The exact role list for every route is the generated **Route index** in [`API.md`](API.md). In short:

| Area | OWNER | ADMIN | MANAGER | ACCOUNTANT | STAFF |
|---|---:|---:|---:|---:|---:|
| Read countries, branches, customers | Yes | Yes | Yes | Yes | Yes |
| Company countries, branches | Yes | Yes | No | No | No |
| Customers (write) | Yes | Yes | Yes | Yes | No |
| Products (write) | Yes | Yes | Yes | No | No |
| Users: list | Yes | Yes | Yes | No | No |
| Users: create, change role, deactivate | Yes | Yes | No | No | No |
| Accounting, exchange rates, audit | Yes | Yes | No | Yes | No |
| Payroll runs: create, cancel, mark paid | Yes | Yes | No | Yes | No |
| Payroll runs: approve | Yes | Yes | No | No | No |
| Company export, assistant switch | Yes | No | No | No | No |
| Stock-count review | Decided per person by job and places in the service, not by role alone |

### Security invariants

- The token carries `userId`, `tenantId` and `role`. It is re-checked against the database on every request: active
  membership, current role, company not deleted or cancelled, person not locked, token issued after the last sign-out
  cut-off.
- `TenantGuard` takes the tenant only from the verified principal. Never trust a tenant id from a body, URL, query
  string or header.
- Tenant CRUD goes through `TenantPrismaService.run` and also carries an explicit `tenantId` filter.
- Row-level security is applied from a separate template and checked in CI (see
  [`../prisma/security/rls-template/README.md`](../prisma/security/rls-template/README.md)). The role templates are in
  `prisma/roles/`; `test/sql/real-roles.sql` checks them and CI runs the end-to-end test a second time with the API
  connected as the three restricted roles (awaiting its first green run).
- A new route must pass `test/docs-routes.test.cjs`: only sign-in, registration, token refresh and revoke, password
  forgot and reset, and the health checks may be reachable without a token.


---

## Phase 12 security configuration and deployment notes

### HTTP perimeter
- Helmet is enabled in `src/main.ts`; CSP is disabled pending a finalized frontend asset-origin policy.
- Global rate limit: 60 requests per minute. Login: 5/minute. Registration: 3/minute.
- The default throttler uses process-local memory. Use shared storage (for example Redis) for multi-instance production.

### Registration
Public registration is disabled unless `ENABLE_PUBLIC_REGISTRATION=true` is explicitly configured. For production, prefer an invitation/owner-provisioning workflow rather than unrestricted signup.

### Login enumeration
The login path performs bcrypt comparison on both known and unknown membership paths. This reduces obvious timing differences but does not replace rate limiting, generic error messages, monitoring, or a full threat-model review.

### Build
Run `npm run build:clean` to remove stale `dist` artifacts before compiling.

### Release blockers remain
Done since this note was written: baseline migration, separate bootstrap and platform roles, refresh-token lifecycle, database isolation tests and an end-to-end test, all running in CI. Still open before production: confirm the restricted-role end-to-end pass is green, shared rate-limit storage, a reviewed email provider, and the legal text review.


---

## Platform console security

- **Separate identity.** `PlatformAdmin` is not a `User` and has no `TenantMembership`. Platform tokens are signed
  with `PLATFORM_JWT_SECRET`, which must differ from `JWT_SECRET` (the app refuses to start otherwise), and carry
  `typ: "platform"`. The tenant strategy requires `userId` and `tenantId`, the platform strategy requires `typ: "platform"`.
- **Two factors, one use per code.** Password plus a 6-digit authenticator code (RFC 6238) on every login. The accepted
  time step is stored and consumed atomically, so a code cannot be replayed. Five failures lock the account for 15 minutes.
- **Optional network allow-list.** `PLATFORM_ALLOWED_IPS` (comma-separated) limits the whole console to known addresses.
- **Own database role.** The platform module reads across tenants, so it uses `PLATFORM_DATABASE_URL`, a dedicated
  role. In production the app refuses to start if it is missing or equal to `DATABASE_URL` or `AUTH_DATABASE_URL`.
  Tenant code never imports `PlatformPrismaService` (a test enforces this).
- **Sessions, people and deletion.** From a company page the operator can sign everyone out, sign one person out, lock
  or unlock one person, and delete or restore the company. Sign-out stores a cut-off time (`sessionsRevokedAt` on the
  company or the membership) and revokes refresh tokens; the tenant `JwtStrategy` refuses any access token issued at or
  before the cut-off, so it takes effect on the next request, not after the 15-minute token life. A lock switches the
  membership off and company admins cannot undo it (there is no tenant-side reactivation); only a console lock can be
  removed from the console. Delete is a soft delete: status becomes CANCELLED, `deletedAt` is set, sign-in and tokens
  stop working, the company is hidden from the list, and nothing is removed. Restore brings it back as SUSPENDED so a
  person must deliberately reactivate it. A deleted company can not be suspended, reactivated or edited until restored.
  There is no automatic purge; erasing data after your retention period is a manual database task you decide on.
  No "log in as the customer" feature exists on purpose.
- **Company data export.** `GET /api/tenant/export` (OWNER only, 3 per hour, `Cache-Control: no-store`) streams the
  company's business tables as JSON lines (every query filters on the company id; row-level security adds a second
  guard where the RLS policies are applied). Secrets, tokens, the platform tables and password
  hashes are never included; people appear as email, name, role and status. Every download is audited as
  `COMPANY_EXPORTED`. It is for portability and cancellation, it is not a point-in-time snapshot, and it is not a backup:
  back up the database itself (managed Postgres point-in-time recovery) and test a restore.
- **Audit.** Every login, failed login, lock, suspension, reactivation and licence change writes a `PlatformAuditLog`
  row in the same transaction as the change. The table is append-only (migration 0012 blocks update, delete and truncate).
  Failed logins do not store the email that was typed.

**Database role setup.** The three roles are templates in `backend/prisma/roles/`: `bootstrap-role.template.sql`
(`ariesforge_auth`, sign-up and sign-in), `runtime-role.template.sql` (`ariesforge_app`, all company work) and
`platform-role.template.sql` (`ariesforge_platform`, this console; it bypasses row-level security and is limited by grants:
no business data and no password hashes). Run each as the database owner after the migrations and the RLS template, set the
passwords out-of-band, and re-run the runtime template after any migration that adds a table. `test/sql/real-roles.sql`
checks all three on a real database in CI.


---

## Admin assistant security

- **It cannot act.** No tool changes data; the only way to ask for a change is a `propose_*` tool, which stores a
  pending proposal. Execution happens only in `ai-proposals.service.ts` when the signed-in admin approves, and a test
  fails if any other file in the assistant calls a change method or touches files or a shell.
- **Prompt injection.** Company names, notes and reasons are written by customers and reach the model through tool
  results. They are wrapped as data with a notice, the system prompt tells the model never to follow instructions found
  in them, and, because the model can only propose, a hostile record can at worst create a proposal you will see and can reject.
- **You approve what is real, not what the model says.** The proposal card shows a summary built by the server from the
  validated parameters. The model's own explanation is shown separately and labelled as such.
- **Everything the model asks for is validated** with the console's own limits (ids, dates, ranges, enums) before it is stored.
- **Data sent to the provider.** Company names, slugs, licence details, counts and audit entries it asks for. Owner names and
  emails, IP addresses, tokens and passwords are never sent. The key is read only inside the provider client.
- **Cost control.** Daily token cap per admin, 6 tool rounds, 12 chats a minute, a 60-second provider timeout.
- **Not included, on purpose:** access to code, servers, deployments, other databases or the tenants' own data. If you later
  want the assistant to carry out fixes and upgrades, do it through a pipeline you control (a pull request or a CI job that
  needs your approval), not by giving the running API write access.


## Legal acceptance (Terms / Privacy / DPA)

- `LegalDocumentVersion` and `LegalAcceptance` are platform-wide evidence tables, not tenant data. They have no `tenantId` column, so there is no RLS policy; the company a user agreed for is stored as `onBehalfOfTenantId`.
- The runtime (tenant) database role needs `GRANT SELECT ON "LegalDocumentVersion"` and `GRANT SELECT, INSERT ON "LegalAcceptance"` (no UPDATE or DELETE). Database triggers (migration `0013_legal_acceptance_guards`) also block updates and deletes, and make published versions immutable apart from `isActive`.
- Users who have an acceptance on record cannot be deleted (deactivate them instead): the foreign key is `ON DELETE RESTRICT` so the evidence is never lost.
- The network address is stored only as an HMAC (key derived from `JWT_SECRET`). Rotating `JWT_SECRET` changes future hashes; old rows stay valid evidence of who and when.
- API: `GET /api/legal/status` and `POST /api/legal/accept` (any signed-in member, for themselves only). `GET/POST /api/platform/legal/versions` (platform console) publish a new active version. Until a version is published nobody is asked to agree.


## Offline sync (desktop and mobile apps)

- `POST /api/sync/push` and `GET /api/sync/pull` are for the apps. Any signed-in company member can use them; every query runs inside
  that company's row-level-security context, so one company can never read or write another's log. Push is limited to 30 and pull
  to 60 requests a minute.
- Entry types are an allow-list (sales, stock movements, stock counts, production runs, rejections, deliveries). Payroll, ledger,
  customer and user data are never carried by sync. Each entry is at most 16 KB and a push at most 200 entries.
- The server **stores and relays** changes. It does not apply them to stock, sales or the ledger. A payload is untrusted input:
  whatever later turns an entry into a real record must validate it (and check the user's role) like any other request.
- A device id belongs to the first user who used it; another user sending the same id is refused. Sending the same change twice is
  harmless (unique on company + device + device number).
- Positions come from `SyncCounter`, one row per company. Taking it locks the row until commit, so positions are issued in commit
  order and a pull never skips an entry that commits late.
- Tenant runtime role grants: `GRANT SELECT, INSERT ON "SyncChange"` and `GRANT SELECT, INSERT, UPDATE ON "SyncCounter"` (no UPDATE
  on the log). Migration 0014 blocks edits and truncation of the log in the database as well. Deleting rows stays possible, for
  company removal and for a retention purge.
- Not done yet: the apps' own client, conflict rules for records that two devices edit, and a retention policy for old entries.

### Reviewing synced stock counts
- A stock count sent by a device never changes stock by itself. `GET /api/sync/counts/pending` lists counts waiting for a decision, with what approving would do; `POST /api/sync/counts/:serverSeq/approve`, `/recount` or `/reject` records the decision. Approving posts one stock movement (ADJUSTMENT up, ISSUE down).
- **Who may do what** is decided by the person's job (`TenantMembership.jobRole`, the 15 job roles of the apps) and the places they are assigned to (`MembershipLocation`), in one table: `src/sync/count-access.ts`. Managers (Bakery, Outlet, Warehouse, Logistics) approve for their own places only; Supervisor, Quality Control and Quality Assurance can review but not approve; Finance Officer approves anywhere; Auditor is read-only and can never approve; Baker, Till Operator and Delivery Runner can only send counts; HR Manager has no count rights. The company owner has full rights; an ADMIN or ACCOUNTANT account with no job set is treated as Admin or Finance Officer; any other account with no job set has no review rights (fail closed).
- Owners and admins set jobs and places through `GET/PUT /api/sync/access` (owner and admin accounts only; only the owner can change the owner). Changes are audited.
- **The difference is measured from the stock the server held when the count was taken** (capped at the moment the server received it, so a fast device clock cannot move it), not from stock now, so sales made since are kept. A count older than 7 days, or one that would make stock negative, is blocked and must be recounted.
- Items and locations are matched by product SKU and warehouse code. Unmatched or invalid counts are shown with the reason and cannot be approved. The payload is re-checked at approval time.
- Other controls: one decision per count (unique key); nobody approves a count they sent except the owner; same advisory lock as normal stock movements; every decision is audited with the person's job; decisions cannot be edited (migration 0015).

### Review limits and count sheets

- **Limits** (`CountPolicy`, one row per company, set only by owner/admin accounts, audited): a *small* limit marks differences worth that much or less so a reviewer can clear them together; a *finance* limit means differences worth more can only be approved by a job with finance rights (Admin, Finance Officer, owner). Worth = |difference| x product cost price. A product without a cost price counts as "unknown" and needs finance while a finance limit is on (fail closed). A limit of 0 is off. The check runs on the server in `approve`, not only in the page, and nothing is posted when it refuses. "Approve all small" in the page approves one count at a time, each audited.
- **Count sheets** (`CountSheet`, `CountSheetLine`): created and closed only by jobs that can approve counts, and only for their own places; counters see only sheets assigned to them. A sheet tracks progress only: it never posts stock, and counts still go through the normal review. Both tables are tenant tables under row-level security.
- **Auditor spot checks:** a count sent by a person whose job is Auditor is a spot check. The server decides this from the job. Such a count never appears in the approval list, cannot be approved, rejected or sent back, never changes stock, and does not count towards a count sheet. It is shown, read-only, with the server quantity at that moment and the latest regular count. The **overview** (counts waiting, sheet progress and overdue sheets per place) is limited to the places the person may see.

## Customer relations (step 7, part 2)
- `/api/crm/*` is for OWNER, ADMIN, MANAGER and ACCOUNTANT only: leads and customer overviews hold contact details, so floor staff are refused on every route.
- A lead is won only by converting it to a customer, lost only with a reason, and a converted lead is final. The database repeats these rules (migration 0025), so a direct write cannot skip them.
- The duplicate check (same email, phone or name) runs on creating a lead and on converting one, so the same person is not entered twice by accident; the caller must confirm explicitly.
- The interaction log is append-only and cannot be dated in the future; stage changes are written by the server, and the API refuses to log a stage change by hand. Tasks and log entries must point at a lead or customer of the same company.
- Owners of leads and tasks must be active members of the company. Every change is audited and every table has row-level security and is in the company export.

## Fleet and logistics (step 7, part 3)
- Setting up vehicles and routes and sending a load out are for OWNER, ADMIN and MANAGER. Floor staff can enter fuel, mark a load ready and record proof of receipt; they cannot dispatch, cancel or approve.
- A vehicle with an expired licence or insurance cannot go out, and a vehicle or driver cannot be on two live deliveries at once (checked in the service and again in the database under a lock, so two dispatchers cannot both win).
- Proof of receipt (who signed) or the reason for a failed stop is required, and a decided stop is final. A delivery with decided stops cannot be cancelled. Records are never deleted.
- Fuel entries are never edited; the odometer must stay in date order; approval is by someone other than the person who entered it (service and database).
- The driver list returns names and employee numbers only: salary stays inside payroll.
- Every table has row-level security and is in the company export; every change is audited.

## Staff shifts (step 7, part 5)

- Rosters, attendance and timesheets are for owners, admins and managers; accountants read. Floor staff have no access, because the records are about people.
- A timesheet's totals are worked out by the database from the marked shifts, not accepted from the caller. It must be decided by someone other than the person who submitted it (service and database), and a decided timesheet is final.
- Shifts on a submitted or approved timesheet cannot be changed, added or removed, so approved hours cannot be rewritten afterwards. Marked attendance cannot be taken back, only corrected until the period is submitted.
- Nobody can be on two shifts at once; the check runs in the database under a lock, so two people rostering at the same moment cannot both succeed.
- The staff list returns names and numbers only: pay stays inside payroll.
- Every table has row-level security and is in the company export; every change is audited.

## Maintenance (step 7, part 4)

- Setting up equipment and running jobs is for owners, admins and managers; any signed-in user can report a breakdown; the cost report is for accountants and above.
- Job states only move forward and finished jobs are frozen, in the service and again in the database. Cost, cancel reason and finish details are accepted only in the matching state.
- The service date cannot be moved back or into the future, and only a finished planned service moves it forward, so history cannot be rewritten by editing equipment.
- Equipment with live jobs cannot be retired. Nothing is deleted.
- Every table has row-level security and is in the company export; every change is audited. Job cost is not posted to the ledger.

## Accounting controls (step 6)

- **The books cannot be rewritten.** A posted journal is never edited or deleted (database triggers, migration 0011). A mistake is fixed by a reversal: a new journal that swaps every debit and credit, which the database checks cancels the original exactly.
- **Closed periods are enforced by the database.** Nothing can be posted dated on or before the lock date, whatever code or tool tries it. Only an owner can move the date back or remove it, and the audit entry keeps the reason.
- **One journal per document.** A unique key on the source document makes a double posting impossible, even with two people clicking at once. A till session is posted only after it is closed.
- **Account roles are checked by kind.** The database refuses to point the cash role at a revenue account, or a role at a retired account.
- **Automatic posting is a request, not a side effect.** Sales and receipts never fail because accounts are missing; the posting run reports what it skipped. Every journal made, reversed or closed writes an audit entry with who, what and the totals.
- **Supplier bills have two keys.** The person who enters a bill cannot approve it (checked in the service and in the database). Payments are append-only, cannot exceed what is owed, and carry a unique bank reference, so a payment cannot be entered twice. An approved bill cannot be edited; it is voided and entered again.
- **Bank reconciliation cannot be faked.** A statement line can only be matched to a posted journal that moved the bank account by the same amount, a reconciliation is recorded only when the statement agrees with the books and nothing is left unmatched, and reconciled lines and reconciliations are final. Statement lines are never edited. Importing a statement twice is harmless.
- **Credit cannot be overdrawn.** A sale on account needs a customer with a credit limit, is for the exact amount in the base currency, and is refused when it would take the customer over the limit; this is checked in the service under a lock and again in the database. A credit note cannot give back more than was put on the account, a payment cannot be more than is owed, and payments are never edited or deleted, only voided with a reason and the person recorded. Cashiers can read a customer's balance but not set limits or record payments.
- **Food-safety records cannot be tidied up afterwards.** The server and the database both decide pass or fail from the stored limit, a failure or excursion must carry the action taken, a failure is verified by someone other than the person who recorded it, and checks, readings, calibrations and specifications are never edited or deleted. A failed calibration takes the instrument out of service.
- **Only owners, admins and accountants** see or change the books; the year-end close is for owners and admins. Both new tables (`AccountMapping`, `AccountingSetting`) are under row-level security and in the company export.

## Till and sales controls (step 5)
- Prices and tax come from the server; a cashier cannot send a price or a discount. Managers and above can, and it is audited with the sale.
- A sale or return sent twice (`clientRef`) is recorded once, and only the person who made it (or a manager) can see it replayed.
- Payment references that look like a card number are refused; no card data is stored. Cards are paid on a terminal outside this system.
- A cashier works only in the session they opened and only at places they are assigned to. Returns are for managers and above.
- Sales, returns, payments and counts cannot be edited or emptied out, even by the application's own database role; a mistake is corrected by a return.
- Closing a session records the difference between counted and expected; the database refuses an "expected" figure that does not match the records.

