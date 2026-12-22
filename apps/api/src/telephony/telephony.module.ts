import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { InboundSmsController } from './inbound-sms.controller.js';
import { InboundSmsService } from './inbound-sms.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [InboundSmsController],
  providers: [InboundSmsService],
  exports: [InboundSmsService],
})
export class TelephonyModule {}
