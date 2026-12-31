import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { BCRYPT_COST } from '../common/security/password';
import { verifyTotp } from '../common/security/totp';
import { PlatformPrismaService } from '../database/platform-prisma.service';
import { PlatformLoginDto } from './dto/platform-login.dto';
import { PlatformAuditService } from './platform-audit.service';

export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

@Injectable()
export class PlatformAuthService {
  private readonly dummyHash = bcrypt.hashSync(randomBytes(24).toString('base64url'), BCRYPT_COST);
  constructor(
    private readonly db: PlatformPrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: PlatformAuditService,
  ) {}

  async login(dto: PlatformLoginDto) {
    const email = dto.email.trim().toLowerCase();
    const now = new Date();
    const admin = await this.db.platformAdmin.findUnique({ where: { email } });
    const locked = !!admin?.lockedUntil && admin.lockedUntil > now;
    // Always a full-cost bcrypt compare, so response time does not reveal whether the account exists.
    const passwordOk = await bcrypt.compare(dto.password, admin?.passwordHash ?? this.dummyHash);
    // The second factor is only checked once the password is right, and a code can be used once.
    const step = admin && admin.isActive && !locked && passwordOk
      ? verifyTotp(admin.totpSecret, dto.totp, now.getTime(), 1, admin.lastTotpStep)
      : null;
    if (!admin || !admin.isActive || locked || !passwordOk || step === null) {
      await this.recordFailure(admin ?? null, locked);
      throw new UnauthorizedException('Invalid credentials');
    }
    // Consume the time step atomically: two parallel logins with the same code cannot both succeed.
    const consumed = await this.db.platformAdmin.updateMany({
      where: { id: admin.id, OR: [{ lastTotpStep: null }, { lastTotpStep: { lt: step } }] },
      data: { lastTotpStep: step, failedLogins: 0, lockedUntil: null, lastLoginAt: now },
    });
    if (consumed.count !== 1) { await this.recordFailure(admin, false); throw new UnauthorizedException('Invalid credentials'); }
    await this.audit.record(this.db, { adminId: admin.id, action: 'PLATFORM_LOGIN' });
    const expiresIn = this.config.get<string>('PLATFORM_JWT_EXPIRES_IN') ?? '15m';
    return { accessToken: this.jwt.sign({ typ: 'platform', adminId: admin.id }, { expiresIn: expiresIn as any }), tokenType: 'Bearer', expiresIn };
  }

  private async recordFailure(admin: { id: string } | null, alreadyLocked: boolean) {
    if (admin && !alreadyLocked) {
      const updated = await this.db.platformAdmin.update({ where: { id: admin.id }, data: { failedLogins: { increment: 1 } }, select: { failedLogins: true } });
      if (updated.failedLogins >= MAX_FAILED_LOGINS) {
        await this.db.platformAdmin.update({ where: { id: admin.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } });
        await this.audit.record(this.db, { adminId: admin.id, action: 'PLATFORM_ACCOUNT_LOCKED', metadata: { minutes: LOCK_MINUTES } });
      }
    }
    // The attempted email is deliberately not stored (it is attacker-controlled input).
    await this.audit.record(this.db, { adminId: admin?.id ?? null, action: 'PLATFORM_LOGIN_FAILED' });
  }
}
