import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PlatformPrismaService } from '../database/platform-prisma.service';
import { PlatformPrincipal, assertPlatformJwtSecret } from './platform-secret';

@Injectable()
export class PlatformJwtStrategy extends PassportStrategy(Strategy, 'platform-jwt') {
  constructor(config: ConfigService, private readonly db: PlatformPrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: assertPlatformJwtSecret(config.get<string>('PLATFORM_JWT_SECRET'), config.get<string>('JWT_SECRET')),
    });
  }

  async validate(payload: { typ?: string; adminId?: string }): Promise<PlatformPrincipal> {
    if (payload.typ !== 'platform' || !payload.adminId) throw new UnauthorizedException();
    // Re-check on every request so deactivating an admin takes effect immediately.
    const admin = await this.db.platformAdmin.findUnique({ where: { id: payload.adminId }, select: { id: true, email: true, name: true, isActive: true } });
    if (!admin?.isActive) throw new UnauthorizedException('Platform account is inactive');
    return { adminId: admin.id, email: admin.email, name: admin.name, typ: 'platform' };
  }
}
