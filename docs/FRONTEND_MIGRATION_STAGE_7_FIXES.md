# Stage 7: review fixes (31 December 2026)

- Sales: till-scoped stock endpoint (`GET /tills/:id/stock`), server price quote (`POST /sales/quote`), cash tendered and change, explicit till-session choice, visible errors.
- Products: description, category and barcode can be cleared; size price and cost can be edited.
- Purchasing: order lines require a catalogue item (unlinked lines could never be received).
- Paging: products, purchase orders, supplier bills and journals load every page.
- Accounting: company base currency, skip reasons, confirmations, reversal, stale reports cleared, local dates.
- Navigation hides pages the role cannot use. `/auth/me` is now mapped correctly.

Not verified: no build, tests or live run. Not covered: legal acceptance screen, clearing numeric product fields.
