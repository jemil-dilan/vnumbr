import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { InstantCodeController } from './instant-code.controller.js';
import { InstantCodeService } from './instant-code.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [InstantCodeController],
  providers: [InstantCodeService],
  exports: [InstantCodeService],
})
export class InstantCodeModule {}
