import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { EmailModule } from '../email/email.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { EmailDeliveryService } from './email-delivery.service.js';
import { MutationOriginGuard, OriginGuard } from './origin.guard.js';
import { SessionGuard } from './session.guard.js';

@Module({
  imports: [EmailModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    EmailDeliveryService,
    OriginGuard,
    // Order matters: authenticate first, then enforce same-origin mutations.
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: MutationOriginGuard },
  ],
})
export class AuthModule {}
