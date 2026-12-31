import { Module } from '@nestjs/common';
import { RolesGuard } from '../common/guards/roles.guard';
import { ExchangeRatesController } from './exchange-rates.controller';
import { ExchangeRatesService } from './exchange-rates.service';
@Module({ controllers: [ExchangeRatesController], providers: [ExchangeRatesService, RolesGuard] }) export class ExchangeRatesModule {}
