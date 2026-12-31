import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

/**
 * Connection used ONLY by the platform (SaaS owner) module. It reads and writes across tenants, so in
 * production it must be its own database role (RLS-bypassing, e.g. BYPASSRLS) and must never be the
 * tenant runtime credential. Tenant request handlers must never inject this service.
 */
@Injectable()
export class PlatformPrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService) {
    const url = config.get<string>('PLATFORM_DATABASE_URL');
    if (config.get<string>('NODE_ENV') === 'production') {
      if (!url) throw new Error('PLATFORM_DATABASE_URL is required in production; do not reuse the tenant runtime credential');
      if (url === config.get<string>('DATABASE_URL') || url === config.get<string>('AUTH_DATABASE_URL')) {
        throw new Error('PLATFORM_DATABASE_URL must be a dedicated credential, different from DATABASE_URL and AUTH_DATABASE_URL');
      }
    }
    super(url ? { datasourceUrl: url } : {});
  }
  async onModuleInit() { await this.$connect(); }
  async onModuleDestroy() { await this.$disconnect(); }
}
