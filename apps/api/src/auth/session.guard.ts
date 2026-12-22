import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hashToken } from './auth.crypto.js';
import { RequestWithAuth } from './auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { IS_PUBLIC_ROUTE } from './public.decorator.js';
import { MFA_ENROLLMENT_ROUTE } from './mfa.decorator.js';

const SESSION_COOKIE = 'vnumber_session';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<RequestWithAuth>();
    const bearerToken = readBearer(request.headers.authorization);
    const token = bearerToken ?? readCookie(request.headers.cookie, SESSION_COOKIE);
    if (!token) throw new UnauthorizedException('Session requise.');

    const session = await this.prisma.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        user: {
          include: {
            memberships: { include: { customer: true, role: true } },
            globalRoles: { include: { role: true } },
          },
        },
      },
    });

    if (!session || session.revokedAt || session.expiresAt <= new Date() || session.user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Session invalide ou expirée.');
    }

    const isAdmin = session.user.globalRoles.length > 0;
    const isMfaEnrollmentRoute = this.reflector.getAllAndOverride<boolean>(MFA_ENROLLMENT_ROUTE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isAdmin && !session.adminMfaVerifiedAt && !isMfaEnrollmentRoute) {
      throw new UnauthorizedException('La vérification MFA administrateur est requise.');
    }

    const membership = session.activeCustomerId
      ? session.user.memberships.find((item) => item.customerId === session.activeCustomerId && item.customer.status === 'ACTIVE')
      : undefined;
    if (session.activeCustomerId && !membership) throw new UnauthorizedException('Session invalide.');

    request.auth = {
      userId: session.userId,
      sessionId: session.id,
      customerId: membership?.customerId ?? null,
      roles: membership ? [membership.role.name] : [],
      globalRoles: session.user.globalRoles.map((item) => item.role.name),
      transport: bearerToken ? 'bearer' : 'cookie',
    };
    return true;
  }
}

function readBearer(header: string | string[] | undefined): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(header);
  return match?.[1] ?? null;
}

function readCookie(header: string | string[] | undefined, name: string): string | null {
  if (typeof header !== 'string') return null;
  for (const item of header.split(';')) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    const value = item.slice(separator + 1).trim();
    return /^[A-Za-z0-9_-]{40,64}$/.test(value) ? value : null;
  }
  return null;
}
