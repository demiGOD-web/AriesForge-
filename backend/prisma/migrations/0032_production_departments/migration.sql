-- Production departments (for example Bakery and Confectionery).
CREATE TABLE "ProductionDepartment" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductionDepartment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProductionDepartment_tenantId_name_key" ON "ProductionDepartment"("tenantId", "name");

ALTER TABLE "ProductionDepartment" ADD CONSTRAINT "ProductionDepartment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
