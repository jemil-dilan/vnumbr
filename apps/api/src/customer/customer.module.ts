import { Module, type Provider } from '@nestjs/common';
import { config } from '../config/configuration.js';
import { MockIntegrationsModule } from '../integrations/mock/mock-integrations.module.js';
import { RENTAL_NUMBER_PORT } from '../integrations/ports/tokens.js';
import { ProviderCredentialsModule } from '../integrations/provider-credentials.module.js';
import { ProviderCredentialsService } from '../integrations/provider-credentials.service.js';
import { DidwwAdapter } from '../integrations/telephony/didww.adapter.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { FxModule } from '../integrations/fx/fx.module.js';
import { TelephonyModule } from '../telephony/telephony.module.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { CustomerController } from './customer.controller.js';
import { AccountController } from './account.controller.js';
import { BillingService } from './billing.service.js';
import { CustomerService } from './customer.service.js';

// In mock mode the port comes from MockIntegrationsModule. In sandbox/live the
// real DIDWW adapter is bound here so the send SMS endpoint can use it.
const mockModules = config.integrationMode === 'mock' ? [MockIntegrationsModule] : [];
const realAdapters: Provider[] = config.integrationMode === 'mock'
  ? []
  : [
      {
        provide: DidwwAdapter,
        useFactory: (credentials: ProviderCredentialsService) =>
          new DidwwAdapter({ scope: 'full', resolveSecret: (variable) => credentials.get('didww', variable) }),
        inject: [ProviderCredentialsService],
      },
      { provide: RENTAL_NUMBER_PORT, useExisting: DidwwAdapter },
    ];

@Module({
  imports: [PrismaModule, FxModule, TelephonyModule, ProviderCredentialsModule, ...mockModules],
  controllers: [CustomerController, AccountController],
  providers: [CustomerService, BillingService, ActiveCustomerGuard, ...realAdapters],
})
export class CustomerModule {}
