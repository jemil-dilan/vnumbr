import { Module, type Provider } from '@nestjs/common';
import { config } from '../config/configuration.js';
import { MockIntegrationsModule } from '../integrations/mock/mock-integrations.module.js';
import { EMAIL_PORT } from '../integrations/ports/tokens.js';
import { ProviderCredentialsModule } from '../integrations/provider-credentials.module.js';
import { ProviderCredentialsService } from '../integrations/provider-credentials.service.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { BrevoEmailAdapter } from './brevo-email.adapter.js';
import { EmailOutboxService } from './email-outbox.service.js';

// Mock mode records emails in memory; sandbox/live send through Brevo. The
// outbox itself is always bound, so business code never depends on the mode.
const mockModules = config.integrationMode === 'mock' ? [MockIntegrationsModule] : [];
const realAdapters: Provider[] = config.integrationMode === 'mock'
  ? []
  : [
      {
        provide: BrevoEmailAdapter,
        useFactory: (credentials: ProviderCredentialsService) =>
          new BrevoEmailAdapter({ resolveSecret: (variable) => credentials.get('brevo', variable) }),
        inject: [ProviderCredentialsService],
      },
      { provide: EMAIL_PORT, useExisting: BrevoEmailAdapter },
    ];

@Module({
  imports: [PrismaModule, ProviderCredentialsModule, ...mockModules],
  providers: [...realAdapters, EmailOutboxService],
  exports: [EmailOutboxService],
})
export class EmailModule {}
