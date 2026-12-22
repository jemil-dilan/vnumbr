import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestWithAuth } from './auth.types.js';
import { IS_PUBLIC_ROUTE } from './public.decorator.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function assertAllowedOrigin(request: RequestWithAuth): boolean {
  const origin = request.headers.origin;
  const allowedOrigin = process.env.WEB_ORIGIN;
  // Native clients do not send browser Origin headers. They must present a
  // session already authenticated by SessionGuard; browser cookie sessions
  // remain subject to the configured same-origin check.
  if (origin === undefined && request.auth?.transport === 'bearer') return true;
  if (!allowedOrigin || typeof origin !== 'string' || origin !== new URL(allowedOrigin).origin) {
    throw new ForbiddenException('Origine de la requête non autorisée.');
  }
  return true;
}

/** Explicit guard for public mutations, which have no authenticated context yet. */
@Injectable()
export class OriginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    return assertAllowedOrigin(context.switchToHttp().getRequest<RequestWithAuth>());
  }
}

/**
 * Global CSRF guard: every authenticated mutation must come from the configured
 * web origin or from a bearer client with no Origin header. Safe methods are
 * ignored. Public routes keep their explicit OriginGuard because some of them
 * (native login) are intentionally origin-free.
 */
@Injectable()
export class MutationOriginGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RequestWithAuth & { method?: string }>();
    if (request.method && SAFE_METHODS.has(request.method)) return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    return assertAllowedOrigin(request);
  }
}
