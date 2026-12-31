# AriesForge Frontend Migration — Stage 2 Implementation

**Date:** 31 December 2026

## Scope implemented

This pass extends the React frontend's Products & Materials and Inventory areas using the existing NestJS API contracts. It does not replace the backend ledger or add browser-local business data.

### Products & Materials

- Added product/material editing through `PATCH /api/products/:id`.
- Added active/inactive filtering and activation/deactivation.
- Added editable item master fields supported by the DTO: SKU on create, name, description, unit, category, barcode, shelf life, lot tracking, minimum level, reorder quantity, cost and selling price.
- Added product size/variant creation and activation/deactivation through the existing variant routes.
- Preserved the backend rule that item kind cannot be changed through the update route and that lot tracking cannot be changed after stock history exists.

### Inventory

- Added stock receipt, issue, opening balance and positive adjustment posting through `/api/inventory/movements`.
- Added variant selection when the selected product has active sizes.
- Added expiry and supplier-batch inputs for lot-tracked inbound movements. Issues leave lot allocation to the backend's FEFO logic.
- Added warehouse-to-warehouse transfer creation, transfer receipt with actual received quantities, and discrepancy resolution (write-off or return) through the existing transfer routes.
- Added lot listing, expiry visibility, and hold/release/reject controls. Rejection remains final, consistent with the backend service.

## Important constraints retained

- Stock quantities are not edited directly; all changes post to the stock ledger.
- Transfers are not represented as a single immediate stock move: the sender is deducted at dispatch and the destination is credited on receipt.
- Short receipts require a discrepancy note and remain visible for resolution.
- Lot-tracked issues are allocated by the backend; the frontend does not invent lot quantities.
- Product size requirements and lot restrictions remain server-enforced.

## Not yet implemented / backend gap

- Stock count sheets and count review are not exposed by the current NestJS HTTP controllers. The Prisma schema contains `CountSheet` and `CountSheetLine`, but the supplied backend snapshot has no count-sheet controller/service API for creating sheets, recording counts, approving counts or applying count variances. The legacy frontend's count review also includes synced desktop counts and approval semantics. This must be migrated as a dedicated backend + frontend workflow; it has deliberately not been simulated in the browser.
- Full lot detail/trace timeline UI is not yet exposed in this pass, although the backend `GET /api/lots/:id` endpoint supports it.
- Automated component/integration tests have not been added in this pass.

## Validation

- TypeScript/TSX transpile syntax check passed for the four modified frontend files.
- Full `tsc --noEmit` / Vite production build could not be run: dependency installation is unavailable in this environment (npm registry/cache does not contain all locked packages).
- No backend schema or service files were changed.

## Files changed

- `web/src/pages/ProductsPage.tsx`
- `web/src/pages/InventoryPage.tsx`
- `web/src/api/endpoints.ts`
- `web/src/types/api.ts`
- `docs/FRONTEND_MIGRATION_STAGE_2_IMPLEMENTATION.md`
