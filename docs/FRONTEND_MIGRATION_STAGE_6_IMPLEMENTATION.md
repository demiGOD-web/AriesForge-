# Frontend Migration — Stage 6: Accounting & Finance

## Scope delivered

Added a React accounting workspace backed by the existing NestJS accounting APIs. No database schema or backend business logic was changed.

- Chart of accounts: list active accounts, create accounts, and safely seed the standard chart/mappings through `POST /accounting/chart/seed`.
- Journals: list journal entries, create a balanced two-line draft, and post eligible drafts through the existing journal service.
- Automated postings: inspect pending source documents and request posting of completed till sessions, goods receipts, supplier invoices/payments, payroll, qualifying stock movements, production runs and customer payments through the existing posting service.
- Reports: trial balance, profit and loss, and balance sheet using the existing server-side report calculations.
- Added Accounting & Finance route and navigation entry.

## Business-rule preservation

- All accounting reads and writes use authenticated API requests and the existing tenant-scoped backend.
- Journal validation remains server-side, including account validity, currency/exchange-rate availability, non-zero balanced base-currency totals, and period lock checks.
- Journal posting remains a distinct action from draft creation.
- Automatic source posting is delegated to the existing posting service; the frontend does not create duplicate ledger entries.
- Reports are server-calculated from posted journals in tenant base currency.

## Known scope boundaries

Bank statement import/reconciliation and customer receivables/payment collection are not included in this stage. They remain existing backend domains and should be surfaced in a follow-up finance stage. Year-end close, journal reversal, account-role mapping maintenance and accounting period lock administration are also not exposed in this UI yet.

## Validation

- Reviewed controller routes, DTOs and service response shapes for accounts, journals, posting queue, trial balance, profit-and-loss and balance sheet.
- Frontend dependency directory was not present in the supplied archive; a full `tsc`/Vite build could not be run offline. Live API integration remains to be tested against a running tenant.
