import { Module, type Provider } from '@nestjs/common';
import { config } from '../config/configuration.js';
import { MockInstantAdapter } from '../integrations/mock/mock-instant.adapter.js';
import { MockIntegrationsModule } from '../integrations/mock/mock-integrations.module.js';
import { INSTANT_NUMBER_PORT, RENTAL_NUMBER_PORT } from '../integrations/ports/tokens.js';
import { ProviderCredentialsModule } from '../integrations/provider-credentials.module.js';
import { ProviderCredentialsService } from '../integrations/provider-credentials.service.js';
import { DidwwAdapter } from '../integrations/telephony/didww.adapter.js';
import { PvacodesAdapter } from '../integrations/telephony/pvacodes.adapter.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { WalletModule } from '../wallet/wallet.module.js';
import { InstantFulfillmentService } from './instant-fulfillment.service.js';
import { RentalBillingService } from './rental-billing.service.js';
import { RentalFulfillmentService } from './rental-fulfillment.service.js';

// Same binding rule as CatalogModule: mock ports in mock mode, the real
// adapters in sandbox/live (they report `configured: false` without keys
// instead of failing to boot). Rental writes need the `full` DIDWW scope.
const mockModules = config.integrationMode === 'mock' ? [MockIntegrationsModule] : [];
const realAdapters: Provider[] = config.integrationMode === 'mock'
  ? []
  : [
      ...(config.pvacodesMode === 'mock'
        ? [{ provide: INSTANT_NUMBER_PORT, useFactory: () => new MockInstantAdapter() }]
        : [
            {
              provide: PvacodesAdapter,
              useFactory: (credentials: ProviderCredentialsService) =>
                new PvacodesAdapter({ resolveSecret: (variable) => credentials.get('pvacodes', variable) }),
              inject: [ProviderCredentialsService],
            },
            { provide: INSTANT_NUMBER_PORT, useExisting: PvacodesAdapter },
          ]),
      {
        provide: RENTAL_NUMBER_PORT,
        useFactory: (credentials: ProviderCredentialsService) =>
          new DidwwAdapter({ scope: 'full', resolveSecret: (variable) => credentials.get('didww', variable) }),
        inject: [ProviderCredentialsService],
      },
    ];

@Module({
  imports: [PrismaModule, WalletModule, DocumentsModule, InvoicesModule, NotificationsModule, ProviderCredentialsModule, ...mockModules],
  providers: [...realAdapters, InstantFulfillmentService, RentalFulfillmentService, RentalBillingService],
  exports: [InstantFulfillmentService, RentalFulfillmentService, RentalBillingService],
})
export class FulfillmentModule {}
