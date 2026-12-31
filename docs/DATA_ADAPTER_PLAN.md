# Web app data adapter: mapping and plan (design only, nothing changed yet)

Goal (decided): the backend is the single source of truth, and the web app becomes a client of it, switched over in one cutover.
This document maps what the web app holds today to what the backend already offers, names the gaps, and proposes the order of work.
Counts come from the bundled demo company and from the source; coverage is judged from the backend module list and its API index, not from running both side by side.

## 1. How the web app works today (the hard part)

- One in-memory object, `AFState.db`, holds every collection. Screens read it directly and instantly.
- About 370 `save()` calls and about 196 direct array changes write to it; `AFStore` then sends the whole document to the Node server as one PUT.
- Business rules run in the browser: stock and lot movement, costing, numbering (`seq` counters), approvals, posting to the old journal.
- Almost all of it is in one file: `32-erp-docs.js` (197 saves). Next: `25-overlays` 23, `36-africa` 22, `19-actions` 22, `04-food-safety` 20, `35-sales-orders` 11, `14-people` 10, `23-rejections` 9, `09-departments` 8.
- The backend is the opposite: every change is a request that the server checks (second-person approval, period locks, row security, audit), and a screen must wait for the answer.

So the cutover is not "change where data is stored". It is "stop the browser deciding, and ask the server", in screens written for instant, local answers.

## 2. Coverage: old collection to backend

Covered = a backend module with the same job exists and the importer already uses or could use it. Partial = the backend does part of it.

| Old collection(s) | Backend | Status |
| --- | --- | --- |
| locations | inventory warehouses, branches | Covered (imported) |
| materials, products (sizes) | products/items | Covered (imported) |
| recipes, runs (production), finishedBatches | recipes, production | Covered for recipes and runs; finished batch records need checking |
| stock, stockLog, lots, stockTransfers | inventory, lots, transfers | Covered |
| suppliers, pos, grns, returns, bills | procurement (orders, receipts, supplier bills) | Covered |
| invoices | invoices, receivables | Covered |
| sales, tills, cash counts, deposits | sales (tills, sessions, returns, closing counts) | Covered for tills and sales; deposits and cash counts to check |
| customers, receipts | customers, receivables (credit, payments, statements) | Covered |
| crm* | crm | Covered |
| accounts, journals, tax, fx, bankRecs | accounting, banking, exchange-rates | Covered; the old journal is replaced by the backend ledger |
| staff, payruns, shifts, hr (leave, vacancies, reviews, training, warnings, exits) | payroll, shifts | Partial: staff, pay runs, rosters and timesheets exist; leave, recruitment, reviews, training, warnings, exits do not |
| vehicles, routes, deliveries | fleet | Covered |
| equipment, workOrders | maintenance | Covered |
| ccp*, tempUnits/Logs, instruments, calibrations, productSpecs, qualityCases | quality | Covered in the main; recalls and complaints are listed as not covered |
| entries (waste and rejections, with approval and transfer to QC) | stock write-offs and adjustments only | Gap: the approval flow, reasons, photos and QC hand-off have no module |
| requests (internal stock requests) | transfers (nearest) | Partial |
| soDocs (sales orders, delivery notes), priceLists, promos | none | Gap (price lists and promotions are known step-5 gaps) |
| landed, fixedAssets, budgets, findings | none | Gap |
| forecast (demand forecast) | none | Gap |
| users, roles, location scoping | users, auth (5 roles: owner, admin, manager, accountant, staff) | Partial: the old app has 8 job roles scoped to a location |
| sync (counts, sheets, policy) | sync | Covered |

## 3. Options

A. **Own thin layer (recommended).** A new `AFApi` module and, per area, a small adapter that does two things: reads fill `AFState.db` (so screens keep reading locally), and each write calls the typed backend endpoint, waits for the answer, then refreshes only the affected collection. Backend rules stay on the server. Screens change one area at a time inside the cutover branch. No new dependencies.
B. Local-first sync engine (RxDB, PowerSync, ElectricSQL, Replicache). Rejected earlier: row sync would bypass server-side rules, and it adds weight on a 2 GB device.
C. Keep the Node server's JSON store and only mirror to the backend. Rejected: two sources of truth was the thing the decision removes.

## 4. Order of work inside the one cutover

1. **Read adapter.** Load every covered collection from the backend into the shape screens expect (the importer's mapping in reverse). Parity tests assert the old figures still add up.
2. **Write adapter, one area at a time, behind a switch per area** so each can be tested alone, then all turned on together at cutover: stock and lots, purchasing, sales and tills, accounting, people, fleet, maintenance, quality, CRM.
3. **Gaps.** For every gap in section 2, either build the backend module first or leave that screen out of the first cutover (see question 1 below).
4. **Roles.** Map the 8 old job roles and location scoping to backend roles plus branch access (see question 2).
5. **Cutover rehearsal.** Run the importer on a copy of a real company, compare with the parity tests, run both apps side by side for the totals, then switch.

## 5. Security rules that hold throughout

Strict CSP stays (no inline script or style, no eval), no framing, DOM built with `createElement` and `textContent`, tokens never stored in `localStorage` beyond what `nest-auth.js` already does, no new dependencies without a written reason, secrets only in environment variables. Every write goes through the backend's role and audit checks; the browser never decides approvals.

## 6. Decisions (made)

1. **Gaps:** cut over without the gap screens first. Rejections approval flow, sales orders, price lists and promotions, fixed assets, landed costs, budgets, forecast and HR extras stay on the old JSON store for release one and move later, one module at a time.
2. **Roles:** keep the 5 backend roles and add per-branch access; the 8 old job roles map onto them.
3. **Offline:** the first release needs a connection. Offline selling is built later as its own step.

## 7. Progress

- Read adapter, slice 1 (done): `frontend/js/af-adapter.js` loads locations, materials, products with sizes, suppliers and the stock table in the old shapes. Test: the importer's plan and the adapter are run back to back on the demo company and give back the old data and stock position for position.
- Read adapter, slice 2 (done): purchase orders, goods received notes and supplier bills (`AFAdapter.loadPurchasing`). Notes: the backend order has a branch, not a receiving location, so the old `locId` is the warehouse of the last receipt, else the central warehouse; a draft order reads as the old `pending-approval`, an approved one as `ordered`; void bills are left out; receipts need one detail request per received order (four at a time); the bills list returns at most 200 and the adapter says so when it is full (the backend has no paging for bills yet). Backend orders accept an explicit order number, so old numbers (PO-00001) can be kept on import. Supplier returns (RTN) have no backend module and stay in the gap list.
- Next slices: sales and tills, people, accounting, then fleet, maintenance, quality and CRM; then the write side per area.

## 6 (original questions, kept for the record)

1. **Gaps:** build the missing backend modules before the cutover (longest, nothing lost), or cut over with the gap screens (rejections approval flow, sales orders, price lists and promotions, fixed assets, landed costs, budgets, forecast, HR extras) left on the old JSON store for a first release and moved later.
2. **Roles:** keep 5 backend roles and add per-branch access, or add the old job roles as backend roles.
3. **Offline:** the old app works offline from its cache. Decide whether the new one must keep selling at the till with no network (needs a durable outbox of sales, which is the step-5 offline queue gap) or may require a connection.
