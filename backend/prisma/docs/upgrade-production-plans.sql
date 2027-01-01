-- ONLY for a database that had 0000_baseline applied BEFORE production plans were added. A new database gets all of this from the baseline.
-- Back up first, run once as the schema owner, then re-apply prisma/security/rls-template/tenant_policies.sql.
BEGIN;
CREATE TYPE "ProductionPlanStatus" AS ENUM ('DRAFT', 'PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');
CREATE TABLE "ProductionPlan" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "no" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "qty" DECIMAL(20,6) NOT NULL,
    "dueDate" DATE NOT NULL,
    "notes" TEXT,
    "status" "ProductionPlanStatus" NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductionPlan_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "ProductionRun" ADD COLUMN "planId" TEXT;
CREATE UNIQUE INDEX "ProductionPlan_tenantId_id_key" ON "ProductionPlan"("tenantId", "id");
CREATE UNIQUE INDEX "ProductionPlan_tenantId_no_key" ON "ProductionPlan"("tenantId", "no");
CREATE INDEX "ProductionPlan_tenantId_status_dueDate_idx" ON "ProductionPlan"("tenantId", "status", "dueDate");
CREATE INDEX "ProductionRun_tenantId_planId_idx" ON "ProductionRun"("tenantId", "planId");
ALTER TABLE "ProductionPlan" ADD CONSTRAINT "ProductionPlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductionPlan" ADD CONSTRAINT "ProductionPlan_tenantId_warehouseId_fkey" FOREIGN KEY ("tenantId", "warehouseId") REFERENCES "Warehouse"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductionPlan" ADD CONSTRAINT "ProductionPlan_tenantId_productId_fkey" FOREIGN KEY ("tenantId", "productId") REFERENCES "Product"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductionPlan" ADD CONSTRAINT "ProductionPlan_tenantId_variantId_fkey" FOREIGN KEY ("tenantId", "variantId") REFERENCES "ProductVariant"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductionRun" ADD CONSTRAINT "ProductionRun_tenantId_planId_fkey" FOREIGN KEY ("tenantId", "planId") REFERENCES "ProductionPlan"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
