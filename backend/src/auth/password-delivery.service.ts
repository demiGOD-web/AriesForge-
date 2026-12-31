import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Sends reset links through a configured HTTPS mail-provider webhook. No token is logged. */
@Injectable()
export class PasswordDeliveryService {
  constructor(private readonly config: ConfigService) {}
  async sendReset(email: string, token: string) {
    const endpoint = this.config.get<string>('PASSWORD_RESET_DELIVERY_URL');
    const secret = this.config.get<string>('PASSWORD_RESET_DELIVERY_SECRET');
    const appUrl = this.config.get<string>('APP_PUBLIC_URL');
    if (!endpoint || !secret || !appUrl) throw new ServiceUnavailableException('Password reset delivery is not configured');
    const url = new URL('/reset-password', appUrl); url.searchParams.set('token', token);
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ to: email, template: 'password-reset', resetUrl: url.toString() }) });
    if (!response.ok) throw new ServiceUnavailableException('Password reset delivery failed');
  }
}
