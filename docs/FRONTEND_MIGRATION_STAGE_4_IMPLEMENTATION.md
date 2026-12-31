# AriesForge Frontend Migration — Stage 4: Procurement & Purchasing

**Date:** 31 December 2026

## Scope implemented

- Expanded the purchase-order screen into four work areas: purchase orders, goods receipts, supplier bills, and three-way matching.
- Added draft purchase-order creation using the existing branch, supplier, product and variant catalogues. Supports multiple lines, optional free-text lines, expected delivery date, currency and notes.
- Added the existing backend approval action. The UI explains that maker-checker policy requires a different authorized approver; backend role and creator checks remain authoritative.
- Added partial/full goods receipt entry against approved orders, including receiving warehouse, received quantities, supplier delivery note, supplier lot and expiry date. Empty receipt submissions are blocked in the UI so they cannot fall through to the backend's legacy receive-all behavior.
- Added cancel and close-short actions with required reason prompts.
- Added supplier-bill entry, linked purchase-order selection, approval, partial/full payment and void actions.
- Added three-way match presentation for ordered, received and billed values, line-level quantities, over-billing flag, and explicit warning for linked bills in other currencies.
- Added supplier activation/deactivation using the existing supplier PATCH endpoint.
- Added typed frontend wrappers for the existing procurement endpoints. No backend controller, service, schema or database changes were made.

## Business rules preserved

- Purchase orders are created as drafts and must be approved by a different user; the backend remains authoritative for role and maker-checker enforcement.
- Goods can only be received against approved or partially received orders. Receipt lines must belong to the order and cannot exceed outstanding quantities.
- Goods receipts post inventory movements and lot records through the existing backend ledger service. The frontend does not directly adjust stock.
- Supplier bills support a separate maker-checker approval rule. The bill creator cannot approve their own bill.
- Payments require unique bank references, cannot exceed the outstanding balance, and depend on an effective exchange rate on the payment date.
- Three-way matching only includes linked bills in the purchase order currency in the billed total. Other-currency bills are surfaced separately instead of being silently included.

## Validation

- TypeScript/TSX transpilation syntax checks passed for the changed page, API module and shared types.
- Existing procurement route/controller/DTO contracts were inspected and the frontend calls use the existing route paths and payload names.
- Full `tsc --noEmit` and Vite production build could not be completed because the workspace has no installed frontend dependencies. An `npm ci` attempt timed out in this environment. Do not treat the build as verified.
- No live API integration test was possible without a running authenticated AriesForge backend.

## Files changed

- `web/src/pages/PurchaseOrdersPage.tsx`
- `web/src/pages/SuppliersPage.tsx`
- `web/src/api/endpoints.ts`
- `web/src/types/api.ts`
- `docs/FRONTEND_MIGRATION_STAGE_4_IMPLEMENTATION.md`
