import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from './jwt-auth.guard';
import { CurrentPrincipal } from '../common/decorators/current-principal.decorator';
import { TenantPrincipal } from '../common/tenant-context/tenant-principal';
import { TenantPrismaService } from '../database/tenant-prisma.service';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly tenantDb: TenantPrismaService) {}

  @Post('register') @Throttle({ default: { limit: 3, ttl: 60_000 } }) register(@Body() dto: RegisterDto) { return this.auth.register(dto); }
  @Post('login') @Throttle({ default: { limit: 5, ttl: 60_000 } }) login(@Body() dto: LoginDto) { return this.auth.login(dto); }

  @Post('refresh') @Throttle({ default: { limit: 10, ttl: 60_000 } }) refresh(@Body() dto: RefreshTokenDto) { return this.auth.refresh(dto.refreshToken); }
  @Post('revoke') @Throttle({ default: { limit: 10, ttl: 60_000 } }) revoke(@Body() dto: RefreshTokenDto) { return this.auth.revoke(dto.refreshToken); }
  @Post('password/forgot') @Throttle({ default: { limit: 3, ttl: 60_000 } }) forgotPassword(@Body() dto: ForgotPasswordDto) { return this.auth.requestPasswordReset(dto.email); }
  @Post('password/reset') @Throttle({ default: { limit: 5, ttl: 60_000 } }) resetPassword(@Body() dto: ResetPasswordDto) { return this.auth.resetPassword(dto.token, dto.newPassword); }
  @Post('password/change') @UseGuards(JwtAuthGuard) @Throttle({ default: { limit: 5, ttl: 60_000 } }) changePassword(@CurrentPrincipal() p: TenantPrincipal, @Body() dto: ChangePasswordDto) { return this.auth.changePassword(p.userId, dto); }

  @Get('me') @UseGuards(JwtAuthGuard) me(@CurrentPrincipal() p: TenantPrincipal) {
    return this.tenantDb.run(p.tenantId, async tx => {
      const membership = await tx.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId: p.tenantId, userId: p.userId } }, include: { tenant: { select: { id: true, name: true, slug: true, baseCurrencyCode: true } }, user: { select: { id: true, email: true, firstName: true, lastName: true } } } });
      if (!membership?.isActive) return null;
      return { user: membership.user, tenant: membership.tenant, role: membership.role };
    });
  }
}
