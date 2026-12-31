import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { TenantPrismaService } from './tenant-prisma.service';
import { BootstrapPrismaService } from './bootstrap-prisma.service';

@Global()
@Module({ providers: [PrismaService, TenantPrismaService, BootstrapPrismaService], exports: [PrismaService, TenantPrismaService, BootstrapPrismaService] })
export class DatabaseModule {}
