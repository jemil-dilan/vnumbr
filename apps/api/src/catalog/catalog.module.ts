import { Module, type Provider } from '@nestjs/common';
import { config } from '../config/configuration.js';
import { MockInstantAdapter } from '../integrations/mock/mock-instant.adapter.js';
import { MockIntegrationsModule } from '../integrations/mock/mock-integrations.module.js';
import { INSTANT_NUMBER_PORT, RENTAL_NUMBER_PORT } from '../integrations/ports/tokens.js';
import { ProviderCredentialsModule } from '../integrations/provider-credentials.module.js';
import { ProviderCredentialsService } from '../integrations/provider-credentials.service.js';
import { DidwwAdapter } from '../integrations/telephony/didww.adapter.js';
import { PvacodesAdapter } from '../integrations/telephony/pvacodes.adapter.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { AdminInstantCatalogController } from './admin-instant-catalog.controller.js';
import { AdminRentalCatalogController } from './admin-rental-catalog.controller.js';
import { InstantCatalogController } from './instant-catalog.controller.js';
import { InstantCatalogService } from './instant-catalog.service.js';
import { InstantCatalogSyncService } from './instant-catalog-sync.service.js';
import { RentalCatalogController } from './rental-catalog.controller.js';
import { RentalCatalogService } from './rental-catalog.service.js';
import { RentalCatalogSyncService } from './rental-catalog-sync.service.js';

// In mock mode the ports come from MockIntegrationsModule. In sandbox/live the
// real adapters are bound here, even before their keys are configured, so the
// admin screen can report `configured: false` instead of failing to boot.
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
        provide: DidwwAdapter,
        useFactory: (credentials: ProviderCredentialsService) =>
          new DidwwAdapter({ resolveSecret: (variable) => credentials.get('didww', variable) }),
        inject: [ProviderCredentialsService],
      },
      { provide: RENTAL_NUMBER_PORT, useExisting: DidwwAdapter },
    ];

@Module({
  imports: [PrismaModule, PricingModule, ProviderCredentialsModule, ...mockModules],
  controllers: [
    AdminInstantCatalogController,
    AdminRentalCatalogController,
    InstantCatalogController,
    RentalCatalogController,
  ],
  providers: [
    ...realAdapters,
    InstantCatalogSyncService,
    RentalCatalogSyncService,
    InstantCatalogService,
    RentalCatalogService,
  ],
  exports: [InstantCatalogSyncService, RentalCatalogSyncService, InstantCatalogService, RentalCatalogService],
})
export class CatalogModule {}
