import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';
import { AdminOrdersController } from './admin-orders.controller.js';
import { AdminGuardrailsController } from './admin-guardrails.controller.js';
import { GuardrailsModule } from '../common/guardrails.module.js';
import { ProviderCredentialsModule } from '../integrations/provider-credentials.module.js';
import { WalletModule } from '../wallet/wallet.module.js';

@Module({ imports: [WalletModule, GuardrailsModule, ProviderCredentialsModule], controllers: [AdminController, AdminOrdersController, AdminGuardrailsController], providers: [AdminService] })
export class AdminModule {}
