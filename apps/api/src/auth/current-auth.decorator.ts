import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { AuthContext, RequestWithAuth } from './auth.types.js';

/** Returns the session context set by the global SessionGuard, never client input. */
export const CurrentAuth = createParamDecorator((_data: unknown, context: ExecutionContext): AuthContext => {
  const request = context.switchToHttp().getRequest<RequestWithAuth>();
  if (!request.auth) throw new UnauthorizedException('Session requise.');
  return request.auth;
});
