import { Module } from '@nestjs/common';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { RolesGuard } from '../common/guards/roles.guard';
import { NumberingModule } from '../numbering/numbering.module';
@Module({ imports: [NumberingModule], controllers: [ProductsController], providers: [ProductsService, RolesGuard] }) export class ProductsModule {}
