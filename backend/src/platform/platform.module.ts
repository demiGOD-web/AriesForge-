import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PlatformPrismaService } from '../database/platform-prisma.service';
import { PlatformAuditService } from './platform-audit.service';
import { PlatformAuthService } from './platform-auth.service';
import { PlatformJwtStrategy } from './platform-jwt.strategy';
import { PlatformTenantsService } from './platform-tenants.service';
import { PlatformSecurityService } from './platform-security.service';
import { PlatformLegalService } from './platform-legal.service';
import { PlatformController } from './platform.controller';
import { PlatformJwtGuard, PlatformNetworkGuard } from './platform.guards';
import { assertPlatformJwtSecret } from './platform-secret';
import { PlatformAiController } from './ai/ai.controller';
import { PlatformAiService } from './ai/ai.service';
import { PlatformAiProposalsService } from './ai/ai-proposals.service';
import { AiClientModule } from '../common/ai/ai-client.module';
// AnthropicClient is exported by the shared AiClientModule for both assistants.


/** SaaS-owner console. Deliberately not @Global and not importing AuthModule: it shares no token, secret or DB role with tenants. */
@Module({
  imports: [AiClientModule, JwtModule.registerAsync({ inject: [ConfigService], useFactory: (config: ConfigService) => ({
    secret: assertPlatformJwtSecret(config.get<string>('PLATFORM_JWT_SECRET'), config.get<string>('JWT_SECRET')),
  }) })],
  controllers: [PlatformController, PlatformAiController],
  providers: [PlatformPrismaService, PlatformAuditService, PlatformLegalService, PlatformAiService, PlatformAiProposalsService, PlatformAuthService, PlatformTenantsService, PlatformSecurityService, PlatformJwtStrategy, PlatformJwtGuard, PlatformNetworkGuard],
})
export class PlatformModule {}
