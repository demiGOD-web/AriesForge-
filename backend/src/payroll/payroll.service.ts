import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, PayrollLineType } from '@prisma/client';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { CreatePayrollRunDto } from './dto/create-payroll-run.dto';

@Injectable()
export class PayrollService {
  constructor(private readonly db: TenantPrismaService) {}

  employees(tenantId: string, actorId: string, role: string, branchId?: string) {
    return this.db.run(tenantId, async tx => {
      // Managers can administer employee records but must not receive salary data.
      const rows = await tx.employee.findMany({
        where: { tenantId, ...(branchId ? { branchId } : {}) },
        select: { id: true, tenantId: true, branchId: true, employeeNumber: true, firstName: true, lastName: true, email: true, phone: true, countryCode: true, jobTitle: true, hireDate: true, terminationDate: true, status: true, createdAt: true, updatedAt: true, ...(role === 'OWNER' || role === 'ADMIN' || role === 'ACCOUNTANT' ? { salaryAmount: true, salaryCurrencyCode: true } : {}) },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], take: 100,
      });
      await tx.auditLog.create({ data: { tenantId, actorUserId: actorId, action: 'PAYROLL_EMPLOYEE_LIST_VIEWED', entityType: 'Employee', metadata: { branchId: branchId ?? null, salaryIncluded: ['OWNER','ADMIN','ACCOUNTANT'].includes(role), resultCount: rows.length } } });
      return rows;
    });
  }

  createEmployee(tenantId: string, actorId: string, dto: CreateEmployeeDto) {
    return this.db.run(tenantId, async tx => {
      const [branch, country, currency, tenantCountry] = await Promise.all([
        tx.branch.findFirst({ where: { id: dto.branchId, tenantId, isActive: true } }),
        tx.country.findUnique({ where: { code: dto.countryCode } }),
        tx.currency.findUnique({ where: { code: dto.salaryCurrencyCode } }),
        tx.tenantCountry.findUnique({ where: { tenantId_countryCode: { tenantId, countryCode: dto.countryCode } } }),
      ]);
      if (!branch) throw new BadRequestException('Branch is not active or does not belong to this tenant');
      if (!country?.isActive || !tenantCountry?.isActive || !currency?.isActive) throw new BadRequestException('Employee country must be active for this tenant and salary currency must be active');
      const hireDate = new Date(dto.hireDate);
      if (Number.isNaN(hireDate.getTime()) || hireDate > new Date()) throw new BadRequestException('Hire date must be a valid date not in the future');
      const employee = await tx.employee.create({ data: { tenantId, branchId: branch.id, employeeNumber: dto.employeeNumber, firstName: dto.firstName, lastName: dto.lastName, email: dto.email, phone: dto.phone, countryCode: dto.countryCode, jobTitle: dto.jobTitle, hireDate, salaryAmount: new Prisma.Decimal(dto.salaryAmount), salaryCurrencyCode: dto.salaryCurrencyCode } });
      await tx.auditLog.create({ data: { tenantId, actorUserId: actorId, action: 'PAYROLL_EMPLOYEE_CREATED', entityType: 'Employee', entityId: employee.id } });
      return employee;
    });
  }

  runs(tenantId: string) {
    return this.db.run(tenantId, tx => tx.payrollRun.findMany({ where: { tenantId }, include: { lines: true }, orderBy: { createdAt: 'desc' }, take: 100 }));
  }

  createRun(tenantId: string, actorId: string, dto: CreatePayrollRunDto) {
    return this.db.run(tenantId, async tx => {
      const start = new Date(dto.periodStart); const end = new Date(dto.periodEnd);
      if (start > end) throw new BadRequestException('periodStart must be before periodEnd');
      const branch = await tx.branch.findFirst({ where: { id: dto.branchId, tenantId, isActive: true }, include: { tenant: { select: { baseCurrencyCode: true } } } });
      if (!branch) throw new BadRequestException('Branch is not active or does not belong to this tenant');
      const currencyCode = branch.operatingCurrencyCode;
      const baseCurrencyCode = branch.tenant.baseCurrencyCode;
      const exchangeRate = await this.resolveFx(tx, tenantId, currencyCode, baseCurrencyCode, end);
      if (dto.lines.length > 500) throw new BadRequestException('A payroll run cannot exceed 500 lines');
      // Serialize period checks and run-number allocation for this tenant branch.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}))`;
      const employeeIds = [...new Set(dto.lines.map(x => x.employeeId))];
      const employees = await tx.employee.findMany({ where: { tenantId, branchId: branch.id, id: { in: employeeIds }, status: 'ACTIVE' } });
      if (employees.length !== employeeIds.length) throw new BadRequestException('Every payroll employee must be active and belong to the selected branch');
      const employeeMap = new Map(employees.map(e => [e.id, e]));
      for (const employee of employees) {
        if (employee.countryCode !== branch.countryCode) throw new BadRequestException(`Employee ${employee.employeeNumber} country differs from the payroll branch country`);
        if (employee.hireDate > end || (employee.terminationDate && employee.terminationDate < start) || employee.status !== 'ACTIVE') throw new BadRequestException(`Employee ${employee.employeeNumber} was not employed during the payroll period`);
      }
      const overlapping = await tx.payrollLine.findFirst({ where: { tenantId, employeeId: { in: employeeIds }, payrollRun: { tenantId, status: { not: 'CANCELLED' }, periodStart: { lte: end }, periodEnd: { gte: start } } }, select: { employeeNumberSnapshot: true } });
      if (overlapping) throw new ConflictException(`An active payroll run already includes employee ${overlapping.employeeNumberSnapshot} for an overlapping period`);
      const grouped = new Map<string, { gross: Prisma.Decimal; deductions: Prisma.Decimal; employer: Prisma.Decimal }>();
      for (const line of dto.lines) {
        const employee = employeeMap.get(line.employeeId)!;
        if (employee.salaryCurrencyCode !== currencyCode) throw new BadRequestException(`Employee ${employee.employeeNumber} salary currency differs from branch operating currency`);
        const totals = grouped.get(line.employeeId) ?? { gross: new Prisma.Decimal(0), deductions: new Prisma.Decimal(0), employer: new Prisma.Decimal(0) };
        const amount = new Prisma.Decimal(line.amount);
        if (line.lineType === 'EARNING') totals.gross = totals.gross.add(amount);
        if (line.lineType === 'DEDUCTION') totals.deductions = totals.deductions.add(amount);
        if (line.lineType === 'EMPLOYER_CONTRIBUTION') totals.employer = totals.employer.add(amount);
        grouped.set(line.employeeId, totals);
      }
      for (const [id, totals] of grouped) {
        if (totals.gross.lessThanOrEqualTo(0)) throw new BadRequestException(`Payroll must include positive earnings for ${employeeMap.get(id)!.employeeNumber}`);
        if (totals.deductions.greaterThan(totals.gross)) throw new BadRequestException(`Deductions exceed gross earnings for ${employeeMap.get(id)!.employeeNumber}`);
      }
      const gross = dto.lines.filter(x => x.lineType === 'EARNING').reduce((a, x) => a.add(x.amount), new Prisma.Decimal(0));
      const deductions = dto.lines.filter(x => x.lineType === 'DEDUCTION').reduce((a, x) => a.add(x.amount), new Prisma.Decimal(0));
      const employer = dto.lines.filter(x => x.lineType === 'EMPLOYER_CONTRIBUTION').reduce((a, x) => a.add(x.amount), new Prisma.Decimal(0));
      const net = gross.sub(deductions);
      // Match the persisted six-decimal per-line base amounts to avoid aggregate drift.
      const baseNet = dto.lines.filter(x => x.lineType !== 'EMPLOYER_CONTRIBUTION').reduce((a, x) => {
        const signed = x.lineType === 'DEDUCTION' ? new Prisma.Decimal(x.amount).negated() : new Prisma.Decimal(x.amount);
        return a.add(signed.mul(exchangeRate).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP));
      }, new Prisma.Decimal(0));
      const dateKey = end.toISOString().slice(0,10).replace(/-/g,'');
      const prefix = `PAY-${dateKey}-`;
      const sequence = await tx.payrollRun.count({ where: { tenantId, runNumber: { startsWith: prefix } } });
      const runNumber = `${prefix}${String(sequence + 1).padStart(5, '0')}`;
      const run = await tx.payrollRun.create({ data: { tenantId, branchId: branch.id, runNumber, periodStart: start, periodEnd: end, currencyCode, baseCurrencyCode, exchangeRateToBase: exchangeRate, grossTotal: gross, deductionsTotal: deductions, employerContributionsTotal: employer, netTotal: net, baseNetTotal: baseNet, createdBy: actorId, lines: { create: dto.lines.map(line => { const employee = employeeMap.get(line.employeeId)!; return { tenantId, employeeId: employee.id, employeeNumberSnapshot: employee.employeeNumber, employeeNameSnapshot: `${employee.firstName} ${employee.lastName}`, lineType: line.lineType as PayrollLineType, code: line.code, description: line.description, amount: new Prisma.Decimal(line.amount), currencyCode, baseAmount: new Prisma.Decimal(line.amount).mul(exchangeRate) }; }) } }, include: { lines: true } });
      await tx.auditLog.create({ data: { tenantId, actorUserId: actorId, action: 'PAYROLL_RUN_CREATED', entityType: 'PayrollRun', entityId: run.id, metadata: { runNumber, employeeCount: employeeIds.length, gross: gross.toString(), net: net.toString() } } });
      return run;
    });
  }

  approve(tenantId: string, actorId: string, id: string) {
    return this.db.run(tenantId, async tx => {
      const run = await tx.payrollRun.findFirst({ where: { id, tenantId } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'DRAFT') throw new ConflictException('Only draft payroll runs can be approved');
      if (run.createdBy === actorId) throw new ConflictException('The payroll run creator cannot approve their own run');
      const changed = await tx.payrollRun.updateMany({ where: { id, tenantId, status: 'DRAFT', createdBy: { not: actorId } }, data: { status: 'APPROVED', approvedBy: actorId, approvedAt: new Date() } });
      if (changed.count !== 1) throw new ConflictException('Payroll run changed concurrently or approval is not permitted');
      const updated = await tx.payrollRun.findFirstOrThrow({ where: { id, tenantId }, include: { lines: true } });
      await tx.auditLog.create({ data: { tenantId, actorUserId: actorId, action: 'PAYROLL_RUN_APPROVED', entityType: 'PayrollRun', entityId: id } });
      return updated;
    });
  }

  cancel(tenantId: string, actorId: string, id: string) {
    return this.db.run(tenantId, async tx => {
      const run = await tx.payrollRun.findFirst({ where: { id, tenantId } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'DRAFT') throw new ConflictException('Only draft payroll runs can be cancelled');
      // Compare-and-set so a concurrent approve and cancel cannot both succeed.
      const changed = await tx.payrollRun.updateMany({ where: { id, tenantId, status: 'DRAFT' }, data: { status: 'CANCELLED' } });
      if (changed.count !== 1) throw new ConflictException('Payroll run changed concurrently and can no longer be cancelled');
      const updated = await tx.payrollRun.findFirstOrThrow({ where: { id, tenantId }, include: { lines: true } });
      await tx.auditLog.create({ data: { tenantId, actorUserId: actorId, action: 'PAYROLL_RUN_CANCELLED', entityType: 'PayrollRun', entityId: id, metadata: { runNumber: run.runNumber } } });
      return updated;
    });
  }

  markPaid(tenantId: string, actorId: string, id: string) {
    return this.db.run(tenantId, async tx => {
      const run = await tx.payrollRun.findFirst({ where: { id, tenantId } });
      if (!run) throw new NotFoundException('Payroll run not found');
      if (run.status !== 'APPROVED') throw new ConflictException('Only approved payroll runs can be marked paid');
      if (run.approvedBy === actorId || run.createdBy === actorId) throw new ConflictException('The payroll creator or approver cannot pay this run');
      const changed = await tx.payrollRun.updateMany({ where: { id, tenantId, status: 'APPROVED', approvedBy: { not: actorId }, createdBy: { not: actorId } }, data: { status: 'PAID', paidBy: actorId, paidAt: new Date() } });
      if (changed.count !== 1) throw new ConflictException('Payroll run changed concurrently or payment is not permitted');
      const updated = await tx.payrollRun.findFirstOrThrow({ where: { id, tenantId } });
      await tx.auditLog.create({ data: { tenantId, actorUserId: actorId, action: 'PAYROLL_RUN_MARKED_PAID', entityType: 'PayrollRun', entityId: id } });
      return updated;
    });
  }

  private async resolveFx(tx: Prisma.TransactionClient, tenantId: string, from: string, to: string, at: Date): Promise<Prisma.Decimal> {
    if (from === to) return new Prisma.Decimal(1);
    const direct = await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: from, toCurrencyCode: to, effectiveAt: { lte: at } }, orderBy: { effectiveAt: 'desc' } });
    if (direct) return direct.rate;
    const inverse = await tx.exchangeRate.findFirst({ where: { tenantId, fromCurrencyCode: to, toCurrencyCode: from, effectiveAt: { lte: at } }, orderBy: { effectiveAt: 'desc' } });
    if (inverse && !inverse.rate.isZero()) return new Prisma.Decimal(1).div(inverse.rate);
    throw new BadRequestException(`No effective exchange rate found for ${from}/${to} at payroll period end`);
  }
}
