import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import { RequestWithAuth } from '../auth/auth.types.js';
import { AdminService } from './admin.service.js';

@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('dashboard')
  dashboard(@Req() request: RequestWithAuth) {
    return this.adminService.dashboard(request.auth!);
  }

  @Get('countries')
  countries(@Req() request: RequestWithAuth) {
    return this.adminService.listCountryRules(request.auth!);
  }

  @Get('integrations/status')
  integrations(@Req() request: RequestWithAuth) {
    return this.adminService.integrationOverview(request.auth!);
  }

  @Post('integrations/:name/test')
  @UseGuards(OriginGuard)
  testIntegration(@Req() request: RequestWithAuth, @Param('name') name: string) {
    return this.adminService.testIntegration(request.auth!, name, clientIp(request));
  }

  @Put('integrations/:name/secrets/:variable')
  @UseGuards(OriginGuard)
  updateIntegrationSecret(
    @Req() request: RequestWithAuth,
    @Param('name') name: string,
    @Param('variable') variable: string,
    @Body() body: unknown,
  ) {
    return this.adminService.updateIntegrationSecret(request.auth!, name, variable, body, clientIp(request));
  }

  @Delete('integrations/:name/secrets/:variable')
  @UseGuards(OriginGuard)
  removeIntegrationSecret(@Req() request: RequestWithAuth, @Param('name') name: string, @Param('variable') variable: string) {
    return this.adminService.removeIntegrationSecret(request.auth!, name, variable, clientIp(request));
  }

  @Patch('countries/:countryCode')
  @UseGuards(OriginGuard)
  updateCountry(@Req() request: RequestWithAuth, @Param('countryCode') countryCode: string, @Body() body: unknown) {
    return this.adminService.updateCountryRule(request.auth!, countryCode, body, clientIp(request));
  }

  @Get('customers')
  customers(@Req() request: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.adminService.listCustomers(request.auth!, query);
  }

  @Patch('customers/:customerId/status')
  @UseGuards(OriginGuard)
  setCustomerStatus(@Req() request: RequestWithAuth, @Param('customerId') customerId: string, @Body() body: unknown) {
    return this.adminService.setCustomerStatus(request.auth!, customerId, body, clientIp(request));
  }

  @Patch('users/:userId/status')
  @UseGuards(OriginGuard)
  setUserStatus(@Req() request: RequestWithAuth, @Param('userId') userId: string, @Body() body: unknown) {
    return this.adminService.setUserStatus(request.auth!, userId, body, clientIp(request));
  }

  // ── Payments ──────────────────────────────────────────────────────────────

  @Get('payments')
  payments(@Req() request: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.adminService.listPayments(request.auth!, query);
  }

  @Get('payments/:paymentId')
  payment(@Req() request: RequestWithAuth, @Param('paymentId') paymentId: string) {
    return this.adminService.getPayment(request.auth!, paymentId);
  }

  // ── Webhooks ──────────────────────────────────────────────────────────────

  @Get('webhooks')
  webhooks(@Req() request: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.adminService.listWebhooks(request.auth!, query);
  }

  @Get('webhooks/:webhookId')
  webhook(@Req() request: RequestWithAuth, @Param('webhookId') webhookId: string) {
    return this.adminService.getWebhook(request.auth!, webhookId);
  }

  @Post('webhooks/:webhookId/requeue')
  @UseGuards(OriginGuard)
  requeueWebhook(@Req() request: RequestWithAuth, @Param('webhookId') webhookId: string) {
    return this.adminService.requeueWebhook(request.auth!, webhookId, clientIp(request));
  }
}

function clientIp(request: RequestWithAuth): string | undefined {
  const candidate = request.ip ?? request.socket?.remoteAddress;
  return candidate?.slice(0, 64);
}
