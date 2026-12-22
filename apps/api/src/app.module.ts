import { Module } from '@nestjs/common';
import { config } from './config/configuration.js';
import { HealthController } from './health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AdminModule } from './admin/admin.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { CustomerModule } from './customer/customer.module.js';
import { MockIntegrationsModule } from './integrations/mock/mock-integrations.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { InstantCodeModule } from './fulfillment/instant-code.module.js';
import { InvoicesModule } from './invoices/invoices.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { PricingModule } from './pricing/pricing.module.js';
import { SupportModule } from './support/support.module.js';
import { WalletModule } from './wallet/wallet.module.js';
import { TelephonyModule } from './telephony/telephony.module.js';

const integrationModules = config.integrationMode === 'mock' ? [MockIntegrationsModule] : [];

@Module({
  imports: [PrismaModule, AuthModule, AdminModule, CustomerModule, WalletModule, PaymentsModule, CatalogModule, PricingModule, OrdersModule, DocumentsModule, InstantCodeModule, InvoicesModule, NotificationsModule, SupportModule, JobsModule, TelephonyModule, ...integrationModules],
  controllers: [HealthController],
})
export class AppModule {}
