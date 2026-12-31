import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

/** Dedicated connection for pre-tenant identity/bootstrap operations only. */
@Injectable()
export class BootstrapPrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService) {
    const url = config.get<string>('AUTH_DATABASE_URL');
    if (config.get<string>('NODE_ENV') === 'production' && !url) {
      throw new Error('AUTH_DATABASE_URL is required in production; do not share the tenant runtime credential');
    }
    super(url ? { datasourceUrl: url } : {});
  }
  async onModuleInit() { await this.$connect(); }
  async onModuleDestroy() { await this.$disconnect(); }
}
