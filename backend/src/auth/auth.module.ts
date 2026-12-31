import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';
import { PasswordDeliveryService } from './password-delivery.service';
import { assertStrongJwtSecret } from '../common/security/jwt-secret';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({ inject: [ConfigService], useFactory: (config: ConfigService) => {
      return { secret: assertStrongJwtSecret(config.get<string>('JWT_SECRET')) };
    } }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, PasswordDeliveryService],
  exports: [PassportModule, JwtModule],
})
export class AuthModule {}
