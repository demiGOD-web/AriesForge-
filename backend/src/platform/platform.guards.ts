import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { ipAllowed, parseAllowedIps } from '../common/security/ip-allowlist';

@Injectable()
export class PlatformJwtGuard extends AuthGuard('platform-jwt') {}

/** Optional: set PLATFORM_ALLOWED_IPS (comma-separated) to restrict the whole console to known addresses. */
@Injectable()
export class PlatformNetworkGuard implements CanActivate {
  private readonly allowed: string[];
  constructor(config: ConfigService) { this.allowed = parseAllowedIps(config.get<string>('PLATFORM_ALLOWED_IPS')); }
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ ip?: string }>();
    if (!ipAllowed(this.allowed, req.ip)) throw new ForbiddenException('Not available from this network');
    return true;
  }
}
