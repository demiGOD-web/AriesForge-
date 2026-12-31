CREATE TYPE "EmployeeStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'TERMINATED');
CREATE TYPE "PayrollRunStatus" AS ENUM ('DRAFT', 'APPROVED', 'PAID', 'CANCELLED');
CREATE TYPE "PayrollLineType" AS ENUM ('EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION');

CREATE TABLE "Employee" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "employeeNumber" TEXT NOT NULL,
  "firstName" TEXT NOT NULL,
  "lastName" TEXT NOT NULL,
  "email" TEXT,
  "phone" TEXT,
  "countryCode" VARCHAR(2) NOT NULL,
  "jobTitle" TEXT,
  "hireDate" TIMESTAMP(3) NOT NULL,
  "terminationDate" TIMESTAMP(3),
  "salaryAmount" DECIMAL(20,6) NOT NULL,
  "salaryCurrencyCode" VARCHAR(3) NOT NULL,
  "status" "EmployeeStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Employee_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "PayrollRun" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "runNumber" TEXT NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "currencyCode" VARCHAR(3) NOT NULL,
  "baseCurrencyCode" VARCHAR(3) NOT NULL,
  "exchangeRateToBase" DECIMAL(24,12) NOT NULL,
  "grossTotal" DECIMAL(20,6) NOT NULL DEFAULT 0,
  "deductionsTotal" DECIMAL(20,6) NOT NULL DEFAULT 0,
  "employerContributionsTotal" DECIMAL(20,6) NOT NULL DEFAULT 0,
  "netTotal" DECIMAL(20,6) NOT NULL DEFAULT 0,
  "baseNetTotal" DECIMAL(20,6) NOT NULL DEFAULT 0,
  "status" "PayrollRunStatus" NOT NULL DEFAULT 'DRAFT',
  "createdBy" TEXT NOT NULL,
  "approvedBy" TEXT,
  "approvedAt" TIMESTAMP(3),
  "paidBy" TEXT,
  "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PayrollRun_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "PayrollLine" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "payrollRunId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "employeeNumberSnapshot" TEXT NOT NULL,
  "employeeNameSnapshot" TEXT NOT NULL,
  "lineType" "PayrollLineType" NOT NULL,
  "code" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "amount" DECIMAL(20,6) NOT NULL,
  "currencyCode" VARCHAR(3) NOT NULL,
  "baseAmount" DECIMAL(20,6) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PayrollLine_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Employee_tenantId_id_key" ON "Employee"("tenantId", "id");
CREATE UNIQUE INDEX "Employee_tenantId_employeeNumber_key" ON "Employee"("tenantId", "employeeNumber");
CREATE INDEX "Employee_tenantId_branchId_status_idx" ON "Employee"("tenantId", "branchId", "status");
CREATE UNIQUE INDEX "PayrollRun_tenantId_id_key" ON "PayrollRun"("tenantId", "id");
CREATE UNIQUE INDEX "PayrollRun_tenantId_runNumber_key" ON "PayrollRun"("tenantId", "runNumber");
CREATE INDEX "PayrollRun_tenantId_branchId_periodStart_periodEnd_idx" ON "PayrollRun"("tenantId", "branchId", "periodStart", "periodEnd");
CREATE INDEX "PayrollRun_tenantId_status_createdAt_idx" ON "PayrollRun"("tenantId", "status", "createdAt");
CREATE INDEX "PayrollLine_tenantId_payrollRunId_idx" ON "PayrollLine"("tenantId", "payrollRunId");
CREATE INDEX "PayrollLine_tenantId_employeeId_idx" ON "PayrollLine"("tenantId", "employeeId");
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "Branch"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_countryCode_fkey" FOREIGN KEY ("countryCode") REFERENCES "Country"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_salaryCurrencyCode_fkey" FOREIGN KEY ("salaryCurrencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollRun" ADD CONSTRAINT "PayrollRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PayrollRun" ADD CONSTRAINT "PayrollRun_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "Branch"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollRun" ADD CONSTRAINT "PayrollRun_currencyCode_fkey" FOREIGN KEY ("currencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollRun" ADD CONSTRAINT "PayrollRun_baseCurrencyCode_fkey" FOREIGN KEY ("baseCurrencyCode") REFERENCES "Currency"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PayrollLine" ADD CONSTRAINT "PayrollLine_tenantId_payrollRunId_fkey" FOREIGN KEY ("tenantId", "payrollRunId") REFERENCES "PayrollRun"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PayrollLine" ADD CONSTRAINT "PayrollLine_tenantId_employeeId_fkey" FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
