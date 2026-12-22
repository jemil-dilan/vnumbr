import { Module } from '@nestjs/common';
import { EmailModule } from '../email/email.module.js';
import { FulfillmentModule } from '../fulfillment/fulfillment.module.js';
import { InstantCodeModule } from '../fulfillment/instant-code.module.js';
import { WalletModule } from '../wallet/wallet.module.js';
import { JobsService } from './jobs.service.js';
import { JobsController } from './jobs.controller.js';

@Module({
  imports: [WalletModule, FulfillmentModule, InstantCodeModule, EmailModule],
  providers: [JobsService],
  controllers: [JobsController],
  exports: [JobsService],
})
export class JobsModule {}
