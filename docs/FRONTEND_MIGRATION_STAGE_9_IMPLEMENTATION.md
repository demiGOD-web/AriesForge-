# Stage 9: Invoices (31 December 2026)

List, view and create draft invoices on the existing API. Not built or run.

Backend gaps: no tax on invoices, no issue/void/payment actions, no link to receivables or the ledger, and no sales-order or quotation model.

Fixes: invoices are numbered from the `SALES_INVOICE` series; a due date before the issue date is rejected; the page loads invoices, customers and products independently. Tests: `backend/test/invoices.test.cjs`. Web app still not built.
