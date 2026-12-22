import { Controller, Get, UseGuards } from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types.js';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { CustomerService } from './customer.service.js';

@Controller('customer')
@UseGuards(ActiveCustomerGuard)
export class CustomerController {
  constructor(private readonly customerService: CustomerService) {}

  @Get('dashboard')
  dashboard(@CurrentAuth() auth: AuthContext) {
    return this.customerService.dashboard(auth);
  }
}
