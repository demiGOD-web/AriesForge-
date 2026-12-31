import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { assertStrongJwtSecret } from '../common/security/jwt-secret';
import { BootstrapPrismaService } from '../database/bootstrap-prisma.service';
import { evaluateLicense } from '../common/license/license';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  // Membership lookup happens before any tenant context exists, so it must use the
  // identity/bootstrap connection (not the tenant runtime role that RLS will restrict).
  constructor(config: ConfigService, private readonly prisma: BootstrapPrismaService) {
    super({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), ignoreExpiration: false, secretOrKey: assertStrongJwtSecret(config.get<string>('JWT_SECRET')) });
  }

  async validate(payload: { userId?: string; tenantId?: string; role?: string; iat?: number }) {
    if (!payload.userId || !payload.tenantId || !payload.role) throw new UnauthorizedException();
    // Re-check membership on every request so revocation/role changes take effect.
    // Select only what the decision needs; never load the password hash here.
    const membership = await this.prisma.tenantMembership.findUnique({
      where: { tenantId_userId: { tenantId: payload.tenantId, userId: payload.userId } },
      select: { isActive: true, role: true, sessionsRevokedAt: true, user: { select: { isActive: true } }, tenant: { select: { status: true, deletedAt: true, sessionsRevokedAt: true, trialEndsAt: true, subscriptionEndsAt: true, graceDays: true } } },
    });
    if (!membership?.isActive || !membership.user.isActive || membership.tenant.status === 'SUSPENDED' || membership.tenant.status === 'CANCELLED' || membership.tenant.deletedAt) {
      throw new UnauthorizedException('Tenant membership is inactive');
    }
    // The platform console can end every session of a company or a person at once. A token issued at or before that
    // moment is refused (iat is in whole seconds, so a token from the same second is refused too; signing in again works).
    const cutoff = Math.max(membership.sessionsRevokedAt?.getTime() ?? 0, membership.tenant.sessionsRevokedAt?.getTime() ?? 0);
    if (cutoff && (typeof payload.iat !== 'number' || payload.iat <= Math.floor(cutoff / 1000))) throw new UnauthorizedException('Your session was ended. Please sign in again.');
    // Subscription/trial expiry (with grace) is enforced here on every request, not only at login.
    const license = evaluateLicense(membership.tenant);
    if (!license.allowed) throw new UnauthorizedException(license.message || 'Subscription is not active');
    if (membership.role !== payload.role) throw new UnauthorizedException('JWT role is no longer current');
    return { userId: payload.userId, tenantId: payload.tenantId, role: membership.role };
  }
}
