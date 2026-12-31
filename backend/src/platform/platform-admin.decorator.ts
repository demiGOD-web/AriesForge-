import { ExecutionContext, createParamDecorator } from '@nestjs/common';
import { PlatformPrincipal } from './platform-secret';

/** The signed-in platform admin (set by PlatformJwtStrategy). */
export const Admin = createParamDecorator((_d: unknown, ctx: ExecutionContext): PlatformPrincipal => ctx.switchToHttp().getRequest<{ user: PlatformPrincipal }>().user);
