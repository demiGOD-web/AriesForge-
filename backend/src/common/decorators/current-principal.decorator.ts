import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { TenantPrincipal } from '../tenant-context/tenant-principal';
export const CurrentPrincipal = createParamDecorator((_data: unknown, context: ExecutionContext): TenantPrincipal => context.switchToHttp().getRequest<{ user: TenantPrincipal }>().user);
