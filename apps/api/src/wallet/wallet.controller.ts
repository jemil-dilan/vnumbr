import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types.js';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { requireTenant } from '../common/tenant.js';
import { FxService } from '../integrations/fx/fx.service.js';
import { WalletService } from './wallet.service.js';

@Controller('wallet')
@UseGuards(ActiveCustomerGuard)
export class WalletController {
  constructor(
    private readonly walletService: WalletService,
    private readonly fxService: FxService,
  ) {}

  @Get('rates')
  async rates() {
    // Real-time FX rates (currency units per 1 EUR)
    const rates = await this.fxService.getRates();
    return { base: 'EUR', rates, source: 'real-time' };
  }

  @Get('ledger')
  ledger(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const tenant = requireTenant(auth);
    return this.walletService.getLedger(tenant.customerId, query);
  }

  @Get()
  async wallet(@CurrentAuth() auth: AuthContext, @Query() query: Record<string, unknown>) {
    const tenant = requireTenant(auth);
    return this.walletService.getWallet(tenant.customerId, query.currency);
  }
}
