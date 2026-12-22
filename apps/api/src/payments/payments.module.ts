import { Module } from '@nestjs/common';
import { config } from '../config/configuration.js';
import { CinetPayAdapter } from '../integrations/payments/cinetpay.adapter.js';
import { StripeAdapter } from '../integrations/payments/stripe.adapter.js';
import { FxModule } from '../integrations/fx/fx.module.js';
import { ProviderCredentialsModule } from '../integrations/provider-credentials.module.js';
import { ProviderCredentialsService } from '../integrations/provider-credentials.service.js';
import type { PaymentPort } from '../integrations/ports/payment.port.js';
import { PAYMENT_PORT } from '../integrations/ports/tokens.js';
import { MockIntegrationsModule } from '../integrations/mock/mock-integrations.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { WalletModule } from '../wallet/wallet.module.js';
import { PaymentProvidersService } from './payment-providers.service.js';
import { PAYMENT_ADAPTERS } from './payment-providers.types.js';
import { PaymentWebhooksController } from './payment-webhooks.controller.js';
import { PaymentWebhooksService } from './payment-webhooks.service.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';

const mockModules = config.integrationMode === 'mock' ? [MockIntegrationsModule] : [];

@Module({
  imports: [PrismaModule, WalletModule, FxModule, InvoicesModule, NotificationsModule, ProviderCredentialsModule, ...mockModules],
  controllers: [PaymentsController, PaymentWebhooksController],
  providers: [
    {
      provide: CinetPayAdapter,
      useFactory: (credentials: ProviderCredentialsService) =>
        new CinetPayAdapter({ resolveSecret: (variable) => credentials.get('cinetpay', variable) }),
      inject: [ProviderCredentialsService],
    },
    {
      provide: StripeAdapter,
      useFactory: (credentials: ProviderCredentialsService) =>
        new StripeAdapter({ resolveSecret: (variable) => credentials.get('stripe', variable) }),
      inject: [ProviderCredentialsService],
    },
    {
      provide: PAYMENT_ADAPTERS,
      useFactory: (cinetpay: CinetPayAdapter, stripe: StripeAdapter, mock?: PaymentPort) => {
        const adapters = new Map<string, PaymentPort>();
        adapters.set(cinetpay.name, cinetpay);
        adapters.set(stripe.name, stripe);
        if (mock) adapters.set(mock.name, mock);
        return adapters;
      },
      inject: [CinetPayAdapter, StripeAdapter, { token: PAYMENT_PORT, optional: true }],
    },
    PaymentProvidersService,
    PaymentsService,
    PaymentWebhooksService,
  ],
  exports: [PaymentsService, PaymentWebhooksService],
})
export class PaymentsModule {}
