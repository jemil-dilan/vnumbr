import { Module, type Provider } from '@nestjs/common';
import { config } from '../config/configuration.js';
import { EmailModule } from '../email/email.module.js';
import { LocalStorageAdapter } from '../integrations/mock/local-storage.adapter.js';
import { MockIntegrationsModule } from '../integrations/mock/mock-integrations.module.js';
import { STORAGE_PORT } from '../integrations/ports/tokens.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AdminLegalMentionsController } from './admin-legal.controller.js';
import { InvoicesController } from './invoices.controller.js';
import { InvoicesService } from './invoices.service.js';

// Same binding rule as DocumentsModule: mock ports in mock mode; in
// sandbox/live the local filesystem adapter stands in until the real S3
// adapter is wired. PDFs are immutable snapshots, so caching the first render
// in storage is safe.
const mockModules = config.integrationMode === 'mock' ? [MockIntegrationsModule] : [];
const realAdapters: Provider[] = config.integrationMode === 'mock'
  ? []
  : [{ provide: STORAGE_PORT, useFactory: () => new LocalStorageAdapter() }];

@Module({
  imports: [PrismaModule, EmailModule, ...mockModules],
  controllers: [InvoicesController, AdminLegalMentionsController],
  providers: [...realAdapters, InvoicesService],
  exports: [InvoicesService],
})
export class InvoicesModule {}
