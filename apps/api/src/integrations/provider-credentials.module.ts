import { Module } from '@nestjs/common';
import { ProviderCredentialsService } from './provider-credentials.service.js';

// PrismaModule is global, so this only needs to expose the service to the
// modules that read provider secrets (catalog, fulfillment, payments, email)
// and to the admin module that writes them.
@Module({
  providers: [ProviderCredentialsService],
  exports: [ProviderCredentialsService],
})
export class ProviderCredentialsModule {}
