# AriesForge Frontend Migration — Stage 5: Sales & Point of Sale

**Date:** 31 December 2026

## Scope implemented

- Added a Sales & POS workspace to the React application and both navigation layouts.
- Added product search and sellable-item selection using active product/variant catalogue prices and stock at the selected till's warehouse.
- Added cart quantity editing and manager-only line discounts, with the backend remaining authoritative for price/discount permissions and tax calculation.
- Added customer selection for account sales and payment method selection (cash, card, transfer, mobile, other, account) with an optional payment reference.
- Added sale history with receipt number, date, line count, payment methods and total.
- Added manager return processing with line quantities, reason, refund method and RESTOCK/WASTE disposition.
- Added till-session listing, opening sessions and closing sessions with physical counts and variance notes.
- Added typed API wrappers for the existing `/sales`, `/sale-returns`, `/tills`, `/till-sessions` and `/customers` endpoints.

## Business rules preserved

- A sale is recorded only against an open till session. The backend validates till access, catalogue prices, product variants, stock availability, taxes, payment settlement and customer credit limits.
- Sales are immutable after recording; corrections use the existing manager-controlled return workflow.
- Stock deductions and return receipts are posted by the backend stock ledger, not by the browser.
- Manager-only discounts are sent as line discount percentages and are re-authorized by the backend.
- Returns require an open session, manager role, reason, valid original sale lines and remaining refundable quantities. The backend validates refund method and cash availability.
- Till closure submits physical counts; the backend checks all payment methods used and requires notes for variances.
- No backend controller, service, schema or database changes were made.

## Validation

- TypeScript/TSX syntax transpilation checks passed for the changed page, API module, app routes and navigation.
- Existing sales, returns, till and till-session controllers/DTOs/services were inspected and the frontend API paths and payload field names match those contracts.
- `npm run build` could not complete because the supplied `node_modules` tree is incomplete (missing React and other type definitions). An offline clean install could not complete because required packages are absent from the npm cache. The production build is therefore **not verified**.
- No live authenticated backend integration test was possible in this environment.

## Files changed

- `web/src/pages/SalesPage.tsx`
- `web/src/api/endpoints.ts`
- `web/src/App.tsx`
- `web/src/components/Layout.tsx`
- `web/src/styles/app.css`
- `docs/FRONTEND_MIGRATION_STAGE_5_IMPLEMENTATION.md`
- Return UI also supports account credit and optional expiry dates for restocked goods; the backend enforces expiry requirements for lot-tracked items.
