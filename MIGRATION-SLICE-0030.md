# AriesForge migration slice 0030 — supplier batch validation

## Implemented

- Added a supplier-level `reusesBatchCodes` setting, defaulting to `false`.
- Added create/update API DTO support and a control in the React supplier directory.
- Ported legacy supplier batch normalization (trim, collapse whitespace, case-insensitive comparison).
- Receiving now requires a supplier batch code and expiry date for lot-tracked items.
- Receiving rejects expired stock and conflicting expiry dates for a previously received supplier/material/batch identity.
- Suppliers explicitly marked as code-reusers can reuse a code with a different expiry; the receipt response includes a warning.
- Repeated code with the same expiry is reported as a continuation; a gap over 90 days is flagged as a possible code reuse.
- Validation runs inside the receipt transaction before the GRN or stock ledger writes, so rejected receipts do not leave partial records.

## Files changed

- `backend/prisma/schema.prisma`
- `backend/prisma/migrations/0030_supplier_batch_code_reuse/migration.sql`
- `backend/src/procurement/dto/create-supplier.dto.ts`
- `backend/src/procurement/procurement.service.ts`
- `backend/test/procurement.test.cjs`
- `web/src/types/api.ts`
- `web/src/api/endpoints.ts`
- `web/src/pages/SuppliersPage.tsx`
- `web/src/pages/PurchaseOrdersPage.tsx`

## Verification

Passed:

```bash
node --test backend/test/procurement.test.cjs
node --test backend/test/migrations-chain.test.cjs
node --test backend/test/legacy-parity.test.cjs backend/test/lots-transfers.test.cjs backend/test/procurement.test.cjs backend/test/migrations-chain.test.cjs
```

The combined targeted run passed 29 tests. Full Prisma validation and frontend/backend production builds were not run in this environment because dependency installation did not complete.

## Deployment

1. Back up the database.
2. Run `cd backend && npm run prisma:migrate:deploy`.
3. Run `npm run prisma:generate` and the normal backend build.
4. Build and deploy the React frontend with the matching backend release.
5. Existing suppliers default to `reusesBatchCodes = false`; enable it only for suppliers known to reuse printed codes.
