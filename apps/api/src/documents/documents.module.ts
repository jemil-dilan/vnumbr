import { Module, type Provider } from '@nestjs/common';
import { config } from '../config/configuration.js';
import { LocalStorageAdapter } from '../integrations/mock/local-storage.adapter.js';
import { MockIntegrationsModule } from '../integrations/mock/mock-integrations.module.js';
import { STORAGE_PORT } from '../integrations/ports/tokens.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AdminDocumentsController } from './admin-documents.controller.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { KycService } from './kyc.service.js';

// Same binding rule as CatalogModule and FulfillmentModule: mock ports in mock
// mode; in sandbox/live the local filesystem adapter stands in until the real
// S3 adapter is wired. Documents are AES-256-GCM encrypted before they reach
// the storage adapter either way.
const mockModules = config.integrationMode === 'mock' ? [MockIntegrationsModule] : [];
const realAdapters: Provider[] = config.integrationMode === 'mock'
  ? []
  : [{ provide: STORAGE_PORT, useFactory: () => new LocalStorageAdapter() }];

@Module({
  imports: [PrismaModule, NotificationsModule, ...mockModules],
  controllers: [DocumentsController, AdminDocumentsController],
  providers: [...realAdapters, DocumentsService, KycService],
  exports: [KycService],
})
export class DocumentsModule {}
