import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { RequestWithAuth } from '../auth/auth.types.js';

/**
 * Rejects a customer route when the session has no selected, active workspace.
 * Apply it to every controller that returns tenant-owned data.
 */
@Injectable()
export class ActiveCustomerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestWithAuth>();
    if (!request.auth?.customerId) throw new ForbiddenException('Sélectionnez un espace client actif.');
    return true;
  }
}
