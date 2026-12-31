import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { TenantPrincipal } from '../tenant-context/tenant-principal';

// Must run after JwtAuthGuard. Tenant identity is taken only from the verified JWT principal.
@Injectable()
export class TenantGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: TenantPrincipal; tenantId?: string }>();
    if (!request.user?.userId || !request.user?.tenantId || !request.user?.role) {
      throw new UnauthorizedException('Authenticated tenant context is required');
    }
    request.tenantId = request.user.tenantId;
    return true;
  }
}
