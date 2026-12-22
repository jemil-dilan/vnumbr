import { Module } from '@nestjs/common';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { FxModule } from '../integrations/fx/fx.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { WalletController } from './wallet.controller.js';
import { WalletService } from './wallet.service.js';

@Module({
  imports: [PrismaModule, FxModule],
  controllers: [WalletController],
  providers: [WalletService, ActiveCustomerGuard],
  exports: [WalletService],
})
export class WalletModule {}
