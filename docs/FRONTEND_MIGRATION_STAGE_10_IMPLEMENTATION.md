# Stage 10: Issue, tax, void and posting

Design follows the draft -> submit -> cancel pattern of ERPNext (GPL-3.0; ideas only, no code copied). No new dependencies.

- Issue: one tax rate on the whole invoice, tax added on top; company currency only; respects a set credit limit.
- Issued invoices join the customer balance, statement and ageing; existing customer payments settle them.
- Posting: receivable / sales revenue / sales tax. No stock or cost-of-sales entry.
- Void: blocked once payments cover the invoice; a posted journal is flagged for reversal.
- Migration 0029. Not yet run against a real database.

Not done: per-invoice paid status, per-line tax, tax-inclusive prices, foreign currency, credit notes, PDF.
