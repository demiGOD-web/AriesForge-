import { ConflictException, Injectable, UnauthorizedException, UnprocessableEntityException, ForbiddenException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { BootstrapPrismaService } from '../database/bootstrap-prisma.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { PasswordDeliveryService } from './password-delivery.service';
import { evaluateLicense } from '../common/license/license';
import { BCRYPT_COST } from '../common/security/password';
import { withMinDuration } from '../common/security/timing';

@Injectable()
export class AuthService {
  // Random, never-disclosed hash at the SAME cost as real hashes, so comparing against it
  // takes as long as a real check and unknown accounts are not distinguishable by timing.
  private readonly dummyHash = bcrypt.hashSync(randomBytes(24).toString('base64url'), BCRYPT_COST);

  constructor(private readonly prisma: BootstrapPrismaService, private readonly jwt: JwtService, private readonly config: ConfigService, private readonly delivery: PasswordDeliveryService) {}

  async register(dto: RegisterDto) {
    if (this.config.get<string>('ENABLE_PUBLIC_REGISTRATION') !== 'true') {
      throw new ForbiddenException('Public registration is disabled. Ask your organization administrator for an invitation.');
    }
    const email = dto.email.trim().toLowerCase();
    const countryCode = dto.countryCode.trim().toUpperCase();
    const baseCurrencyCode = dto.baseCurrencyCode.trim().toUpperCase();
    const operatingCurrencyCode = (dto.operatingCurrencyCode ?? baseCurrencyCode).trim().toUpperCase();

    const [existingUser, existingTenant, country, baseCurrency, operatingCurrency] = await Promise.all([
      this.prisma.user.findUnique({ where: { email } }),
      this.prisma.tenant.findUnique({ where: { slug: dto.tenantSlug } }),
      this.prisma.country.findUnique({ where: { code: countryCode } }),
      this.prisma.currency.findUnique({ where: { code: baseCurrencyCode } }),
      this.prisma.currency.findUnique({ where: { code: operatingCurrencyCode } }),
    ]);
    if (existingUser) throw new ConflictException('An account with this email already exists');
    if (existingTenant) throw new ConflictException('This company URL is already in use');
    if (!country?.isActive) throw new UnprocessableEntityException('The selected country is unavailable');
    if (!baseCurrency?.isActive || !operatingCurrency?.isActive) throw new UnprocessableEntityException('The selected currency is unavailable');

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_COST);
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const tenant = await tx.tenant.create({ data: { name: dto.companyName.trim(), slug: dto.tenantSlug, baseCurrencyCode } });
        await tx.tenantCountry.create({ data: { tenantId: tenant.id, countryCode, operatingCurrencyCode } });
        const branch = await tx.branch.create({ data: {
          tenantId: tenant.id, countryCode, name: dto.branchName.trim(), code: 'HQ',
          operatingCurrencyCode, timeZone: dto.timeZone?.trim() || null, isHeadOffice: true,
        } });
        const user = await tx.user.create({ data: {
          email, passwordHash, firstName: dto.firstName.trim(), lastName: dto.lastName.trim(),
        } });
        await tx.tenantMembership.create({ data: { tenantId: tenant.id, userId: user.id, role: UserRole.OWNER } });
        return { tenant, branch, user };
      });
      return this.issueToken(result.user.id, result.tenant.id, UserRole.OWNER);
    } catch (error) {
      if (this.isUniqueViolation(error)) throw new ConflictException('The email or company URL is already in use');
      throw error;
    }
  }

  async login(dto: LoginDto) {
    const email = dto.email.trim().toLowerCase();
    const membership = await this.prisma.tenantMembership.findFirst({
      where: { isActive: true, user: { email, isActive: true }, tenant: { slug: dto.tenantSlug, status: { in: ['TRIAL', 'ACTIVE'] }, deletedAt: null } },
      include: { user: true, tenant: true },
    });
    // Always run a full-cost bcrypt compare, even for an unknown email/company.
    const passwordMatches = await bcrypt.compare(dto.password, membership?.user.passwordHash ?? this.dummyHash);
    if (!membership || !passwordMatches) {
      throw new UnauthorizedException('Invalid email, password or company');
    }
    // Only after the password is verified, so this cannot be used to probe which companies exist.
    const license = evaluateLicense(membership.tenant);
    if (!license.allowed) throw new UnauthorizedException(license.message || 'Subscription is not active');
    return this.issueToken(membership.userId, membership.tenantId, membership.role);
  }

  private hashRefreshToken(token: string) { return createHash('sha256').update(token).digest('hex'); }

  private async issueToken(userId: string, tenantId: string, role: UserRole) {
    const payload = { userId, tenantId, role };
    const expiresIn = this.config.get<string>('JWT_EXPIRES_IN') ?? '15m';
    const refreshToken = randomBytes(48).toString('base64url');
    const refreshDays = Math.min(90, Math.max(1, Number(this.config.get<string>('REFRESH_TOKEN_DAYS') ?? 30)));
    await this.prisma.refreshToken.create({ data: {
      tokenHash: this.hashRefreshToken(refreshToken), userId, tenantId,
      expiresAt: new Date(Date.now() + refreshDays * 24 * 60 * 60 * 1000),
    } });
    return { accessToken: this.jwt.sign(payload, { expiresIn: expiresIn as any }), refreshToken, tokenType: 'Bearer', expiresIn };
  }

  async refresh(rawToken: string) {
    const tokenHash = this.hashRefreshToken(rawToken);
    const record = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!record || record.revokedAt || record.expiresAt <= new Date()) throw new UnauthorizedException('Refresh token is invalid or expired');
    const membership = await this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: record.tenantId, userId: record.userId } },
      include: { user: true, tenant: true },
    });
    if (!membership?.isActive || !membership.user.isActive || !['TRIAL', 'ACTIVE'].includes(membership.tenant.status)) {
      throw new UnauthorizedException('Account or membership is inactive');
    }
    const license = evaluateLicense(membership.tenant);
    if (!license.allowed) throw new UnauthorizedException(license.message || 'Subscription is not active');
    // Single-use rotation: conditional revoke ensures two concurrent refreshes cannot both succeed.
    const changed = await this.prisma.refreshToken.updateMany({ where: { id: record.id, revokedAt: null, expiresAt: { gt: new Date() } }, data: { revokedAt: new Date() } });
    if (changed.count !== 1) throw new UnauthorizedException('Refresh token has already been used');
    return this.issueToken(record.userId, record.tenantId, membership.role);
  }

  async revoke(rawToken: string) {
    await this.prisma.refreshToken.updateMany({ where: { tokenHash: this.hashRefreshToken(rawToken), revokedAt: null }, data: { revokedAt: new Date() } });
    return { revoked: true };
  }


  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.isActive || !(await bcrypt.compare(dto.currentPassword, user.passwordHash))) throw new UnauthorizedException('Current password is incorrect');
    if (dto.currentPassword === dto.newPassword) throw new UnprocessableEntityException('New password must differ from current password');
    const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_COST);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
      this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.prisma.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } }),
    ]);
    return { changed: true, sessionsRevoked: true };
  }

  async requestPasswordReset(emailInput: string) {
    const email = emailInput.trim().toLowerCase();
    // Identical public response AND similar latency whether or not the account exists:
    // the e-mail provider call is not awaited, and the response is held to a floor
    // that is longer than the database work done for an existing account.
    return withMinDuration(400, async () => {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (user?.isActive) {
        const raw = randomBytes(48).toString('base64url');
        const hours = Math.min(48, Math.max(1, Number(this.config.get<string>('PASSWORD_RESET_HOURS') ?? 1)));
        await this.prisma.$transaction(async tx => {
          await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
          await tx.passwordResetToken.create({ data: { tokenHash: this.hashRefreshToken(raw), userId: user.id, expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000) } });
        });
        // Fire and forget: delivery failures must not change the public response or its timing.
        void this.delivery.sendReset(user.email, raw).catch(() => undefined);
      }
      return { message: 'If the account exists, password reset instructions will be sent.' };
    });
  }

  async resetPassword(rawToken: string, newPassword: string) {
    const tokenHash = this.hashRefreshToken(rawToken);
    const record = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    const now = new Date();
    if (!record || record.usedAt || record.expiresAt <= now) throw new UnauthorizedException('Password reset token is invalid or expired');
    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
    await this.prisma.$transaction(async tx => {
      const claimed = await tx.passwordResetToken.updateMany({ where: { id: record.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (claimed.count !== 1) throw new UnauthorizedException('Password reset token has already been used');
      await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
      await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.passwordResetToken.updateMany({ where: { userId: record.userId, usedAt: null }, data: { usedAt: now } });
    });
    return { reset: true, sessionsRevoked: true };
  }

  private isUniqueViolation(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'P2002';
  }
}
