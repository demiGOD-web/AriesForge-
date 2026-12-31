CREATE TYPE "SupplierInvoiceStatus" AS ENUM ('DRAFT','APPROVED','PARTIALLY_PAID','PAID','VOID');
CREATE TYPE "BankTransactionStatus" AS ENUM ('UNMATCHED','MATCHED','RECONCILED','IGNORED');
CREATE TABLE "SupplierInvoice" (
 "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "supplierId" TEXT NOT NULL, "purchaseOrderId" TEXT,
 "invoiceNumber" TEXT NOT NULL, "supplierReference" TEXT, "invoiceDate" TIMESTAMP(3) NOT NULL, "dueDate" TIMESTAMP(3),
 "currencyCode" VARCHAR(3) NOT NULL, "baseCurrencyCode" VARCHAR(3) NOT NULL, "exchangeRateToBase" DECIMAL(24,12) NOT NULL,
 "subtotal" DECIMAL(20,6) NOT NULL, "taxAmount" DECIMAL(20,6) NOT NULL DEFAULT 0, "total" DECIMAL(20,6) NOT NULL,
 "baseTotal" DECIMAL(20,6) NOT NULL, "amountPaid" DECIMAL(20,6) NOT NULL DEFAULT 0, "status" "SupplierInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
 "createdBy" TEXT NOT NULL, "approvedBy" TEXT, "approvedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "SupplierInvoice_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "SupplierInvoice_tenantId_id_key" ON "SupplierInvoice"("tenantId","id");
CREATE UNIQUE INDEX "SupplierInvoice_tenantId_supplierId_invoiceNumber_key" ON "SupplierInvoice"("tenantId","supplierId","invoiceNumber");
CREATE INDEX "SupplierInvoice_tenantId_status_dueDate_idx" ON "SupplierInvoice"("tenantId","status","dueDate");
ALTER TABLE "SupplierInvoice" ADD CONSTRAINT "SupplierInvoice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupplierInvoice" ADD CONSTRAINT "SupplierInvoice_tenantId_supplierId_fkey" FOREIGN KEY ("tenantId","supplierId") REFERENCES "Supplier"("tenantId","id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TABLE "SupplierPayment" (
 "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "supplierId" TEXT NOT NULL, "supplierInvoiceId" TEXT NOT NULL, "paymentReference" TEXT NOT NULL,
 "paymentDate" TIMESTAMP(3) NOT NULL, "currencyCode" VARCHAR(3) NOT NULL, "amount" DECIMAL(20,6) NOT NULL, "baseAmount" DECIMAL(20,6) NOT NULL,
 "exchangeRateToBase" DECIMAL(24,12) NOT NULL, "createdBy" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "SupplierPayment_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "SupplierPayment_tenantId_paymentReference_key" ON "SupplierPayment"("tenantId","paymentReference");
CREATE INDEX "SupplierPayment_tenantId_supplierInvoiceId_paymentDate_idx" ON "SupplierPayment"("tenantId","supplierInvoiceId","paymentDate");
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_tenantId_supplierId_fkey" FOREIGN KEY ("tenantId","supplierId") REFERENCES "Supplier"("tenantId","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SupplierPayment" ADD CONSTRAINT "SupplierPayment_tenantId_supplierInvoiceId_fkey" FOREIGN KEY ("tenantId","supplierInvoiceId") REFERENCES "SupplierInvoice"("tenantId","id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TABLE "BankAccount" (
 "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "branchId" TEXT NOT NULL, "accountId" TEXT, "name" TEXT NOT NULL, "bankName" TEXT NOT NULL,
 "accountNumberLast4" TEXT, "currencyCode" VARCHAR(3) NOT NULL, "isActive" BOOLEAN NOT NULL DEFAULT true, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "BankAccount_tenantId_id_key" ON "BankAccount"("tenantId","id");
CREATE INDEX "BankAccount_tenantId_branchId_isActive_idx" ON "BankAccount"("tenantId","branchId","isActive");
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "BankTransaction" (
 "id" TEXT NOT NULL, "tenantId" TEXT NOT NULL, "bankAccountId" TEXT NOT NULL, "externalId" TEXT, "transactionDate" TIMESTAMP(3) NOT NULL,
 "description" TEXT NOT NULL, "amount" DECIMAL(20,6) NOT NULL, "currencyCode" VARCHAR(3) NOT NULL, "status" "BankTransactionStatus" NOT NULL DEFAULT 'UNMATCHED',
 "matchedJournalEntryId" TEXT, "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "reconciledAt" TIMESTAMP(3), CONSTRAINT "BankTransaction_pkey" PRIMARY KEY ("id"));
CREATE UNIQUE INDEX "BankTransaction_tenantId_externalId_key" ON "BankTransaction"("tenantId","externalId");
CREATE INDEX "BankTransaction_tenantId_bankAccountId_transactionDate_idx" ON "BankTransaction"("tenantId","bankAccountId","transactionDate");
CREATE INDEX "BankTransaction_tenantId_status_idx" ON "BankTransaction"("tenantId","status");
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_tenantId_bankAccountId_fkey" FOREIGN KEY ("tenantId","bankAccountId") REFERENCES "BankAccount"("tenantId","id") ON DELETE CASCADE ON UPDATE CASCADE;
