import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AdminPricingController } from './admin-pricing.controller.js';
import { AdminPricingService } from './admin-pricing.service.js';
import { PricingController } from './pricing.controller.js';
import { PricingService } from './pricing.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [PricingController, AdminPricingController],
  providers: [PricingService, AdminPricingService],
  exports: [PricingService],
})
export class PricingModule {}
