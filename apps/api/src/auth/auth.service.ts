import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { createOpaqueToken, hashPassword, hashToken, verifyPassword } from './auth.crypto.js';
import { EmailDeliveryService } from './email-delivery.service.js';
import { RequestWithAuth } from './auth.types.js';
import {
  assertMfaEncryptionKeyConfigured,
  createRecoveryCodes,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  hashRecoveryCode,
  matchingTotpStep,
} from './mfa.crypto.js';

const SESSION_DAYS = 14;
const VERIFICATION_HOURS = 24;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly emailDelivery: EmailDeliveryService,
  ) {}

  async register(input: unknown, request: RequestWithAuth): Promise<{ status: 'verification_required' }> {
    const body = record(input);
    const email = normalizedEmail(body.email);
    const name = requiredString(body.name, 'name', 2, 120);
    const password = requiredString(body.password, 'password', 12, 128, false);
    if (!this.emailDelivery.isConfigured()) {
      throw new ServiceUnavailableException('La vérification par e-mail doit être configurée avant l’inscription.');
    }
    await this.enforceRateLimit([
      { scope: 'register-ip', subject: clientIp(request) ?? 'unknown', windowMs: 60 * 60 * 1000, maximum: 20 },
      { scope: 'register-email', subject: email, windowMs: 24 * 60 * 60 * 1000, maximum: 3 },
    ]);
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      throw new ConflictException('Cette adresse e-mail ne peut pas être utilisée.');
    }

    const rawToken = createOpaqueToken();
    const passwordHash = await hashPassword(password);
    const expiresAt = new Date(Date.now() + VERIFICATION_HOURS * 60 * 60 * 1000);

    try {
      await this.prisma.$transaction(async (tx) => {
        const role = await tx.role.upsert({
          where: { name: 'CUSTOMER' },
          update: {},
          create: { name: 'CUSTOMER' },
        });
        const user = await tx.user.create({
          data: { email, name, passwordHash, status: 'PENDING_VERIFICATION' },
        });
        const customer = await tx.customer.create({
          data: { name, billingEmail: email },
        });
        await tx.membership.create({
          data: { userId: user.id, customerId: customer.id, roleId: role.id },
        });
        await tx.verificationToken.create({
          data: {
            userId: user.id,
            tokenHash: hashToken(rawToken),
            purpose: 'EMAIL_VERIFICATION',
            expiresAt,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            customerId: customer.id,
            action: 'AUTH_REGISTERED',
            targetType: 'USER',
            targetId: user.id,
            metadata: {},
          },
        });
      });
    } catch (error) {
      if (isUniqueConflict(error)) throw new ConflictException('Cette adresse e-mail ne peut pas être utilisée.');
      throw error;
    }

    await this.emailDelivery.sendVerification(email, name, rawToken);
    return { status: 'verification_required' };
  }

  async resendVerification(input: unknown, request: RequestWithAuth): Promise<{ status: 'accepted' }> {
    const body = record(input);
    const email = normalizedEmail(body.email);
    await this.enforceRateLimit([
      { scope: 'resend-ip', subject: clientIp(request) ?? 'unknown', windowMs: 60 * 60 * 1000, maximum: 20 },
      { scope: 'resend-email', subject: email, windowMs: 60 * 60 * 1000, maximum: 3 },
    ]);
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true, name: true, status: true } });
    if (!user || user.status !== 'PENDING_VERIFICATION' || !this.emailDelivery.isConfigured()) {
      return { status: 'accepted' };
    }

    const rawToken = createOpaqueToken();
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.verificationToken.updateMany({
        where: { userId: user.id, purpose: 'EMAIL_VERIFICATION', consumedAt: null },
        data: { consumedAt: now },
      }),
      this.prisma.verificationToken.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(rawToken),
          purpose: 'EMAIL_VERIFICATION',
          expiresAt: new Date(now.getTime() + VERIFICATION_HOURS * 60 * 60 * 1000),
        },
      }),
    ]);
    await this.emailDelivery.sendVerification(email, user.name, rawToken);
    return { status: 'accepted' };
  }

  async verifyEmail(input: unknown, request: RequestWithAuth): Promise<{ status: 'verified' }> {
    const body = record(input);
    const token = requiredString(body.token, 'token', 40, 64, false);
    await this.enforceRateLimit([
      { scope: 'verify-ip', subject: clientIp(request) ?? 'unknown', windowMs: 15 * 60 * 1000, maximum: 30 },
      { scope: 'verify-ip-token', subject: `${clientIp(request) ?? 'unknown'}:${hashToken(token)}`, windowMs: 15 * 60 * 1000, maximum: 8 },
    ]);
    const tokenHash = hashToken(token);
    const now = new Date();
    const verification = await this.prisma.verificationToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (!verification || verification.purpose !== 'EMAIL_VERIFICATION' || verification.consumedAt || verification.expiresAt <= now) {
      throw new BadRequestException('Lien de vérification invalide ou expiré.');
    }

    await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.verificationToken.updateMany({
        where: { id: verification.id, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) throw new BadRequestException('Lien de vérification invalide ou expiré.');
      const activated = await tx.user.updateMany({
        where: { id: verification.userId, status: 'PENDING_VERIFICATION' },
        data: { status: 'ACTIVE', emailVerifiedAt: now },
      });
      if (activated.count !== 1) throw new BadRequestException('Ce compte ne peut pas être activé.');
      await tx.auditLog.create({
        data: {
          actorId: verification.userId,
          action: 'AUTH_EMAIL_VERIFIED',
          targetType: 'USER',
          targetId: verification.userId,
          metadata: {},
        },
      });
      const membership = await tx.membership.findFirst({
        where: { userId: verification.userId },
        orderBy: { createdAt: 'asc' },
        select: { customerId: true },
      });
      if (membership) {
        await tx.notification.create({
          data: {
            customerId: membership.customerId,
            kind: 'WELCOME',
            title: 'Bienvenue chez VNumber',
            body: 'Votre compte est actif. Rechargez votre portefeuille pour commencer.',
          },
        });
      }
    });
    await this.emailDelivery.sendWelcome(verification.user.email, verification.user.name);
    return { status: 'verified' };
  }

  async requestPasswordReset(input: unknown, request: RequestWithAuth): Promise<{ status: 'accepted' }> {
    const body = record(input);
    const email = normalizedEmail(body.email);
    await this.enforceRateLimit([
      { scope: 'password-reset-ip', subject: clientIp(request) ?? 'unknown', windowMs: 60 * 60 * 1000, maximum: 20 },
      { scope: 'password-reset-email', subject: email, windowMs: 60 * 60 * 1000, maximum: 3 },
    ]);

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || user.status !== 'ACTIVE' || !user.emailVerifiedAt || !this.emailDelivery.isConfigured()) {
      return { status: 'accepted' };
    }

    const rawToken = createOpaqueToken();
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.verificationToken.updateMany({
        where: { userId: user.id, purpose: 'PASSWORD_RESET', consumedAt: null },
        data: { consumedAt: now },
      });
      await tx.verificationToken.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(rawToken),
          purpose: 'PASSWORD_RESET',
          expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: 'AUTH_PASSWORD_RESET_REQUESTED',
          targetType: 'USER',
          targetId: user.id,
          metadata: {},
        },
      });
    });
    try {
      await this.emailDelivery.sendPasswordReset(email, user.name, rawToken);
    } catch {
      // Keep the response generic so a mail-provider outage cannot reveal whether the account exists.
      this.logger.error(`Password reset email delivery failed for account hash ${hashToken(email)}.`);
    }
    return { status: 'accepted' };
  }

  async resetPassword(input: unknown, request: RequestWithAuth): Promise<{ status: 'password_changed' }> {
    const body = record(input);
    const token = requiredString(body.token, 'token', 40, 64, false);
    const password = requiredString(body.password, 'password', 12, 128, false);
    await this.enforceRateLimit([
      { scope: 'password-reset-token-ip', subject: `${clientIp(request) ?? 'unknown'}:${hashToken(token)}`, windowMs: 15 * 60 * 1000, maximum: 8 },
    ]);

    const verification = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });
    const now = new Date();
    if (!verification || verification.purpose !== 'PASSWORD_RESET' || verification.consumedAt || verification.expiresAt <= now || verification.user.status !== 'ACTIVE') {
      throw new BadRequestException('Lien de réinitialisation invalide ou expiré.');
    }

    const passwordHash = await hashPassword(password);
    await this.prisma.$transaction(async (tx) => {
      const consumed = await tx.verificationToken.updateMany({
        where: { id: verification.id, consumedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) throw new BadRequestException('Lien de réinitialisation invalide ou expiré.');
      await tx.user.update({ where: { id: verification.userId }, data: { passwordHash } });
      await tx.session.updateMany({ where: { userId: verification.userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.auditLog.create({
        data: {
          actorId: verification.userId,
          action: 'AUTH_PASSWORD_RESET_COMPLETED',
          targetType: 'USER',
          targetId: verification.userId,
          metadata: {},
          ipAddress: clientIp(request),
        },
      });
    });
    return { status: 'password_changed' };
  }

  async login(input: unknown, request: RequestWithAuth): Promise<{
    token: string;
    expiresAt: Date;
    status: 'authenticated' | 'mfa_setup_required' | 'mfa_required';
  }> {
    const body = record(input);
    const email = normalizedEmail(body.email);
    const password = requiredString(body.password, 'password', 1, 128, false);
    const ip = clientIp(request) ?? 'unknown';
    const rateKeys = await this.enforceRateLimit([
      { scope: 'login-ip', subject: ip, windowMs: 15 * 60 * 1000, maximum: 50 },
      { scope: 'login-email-ip', subject: `${email}:${ip}`, windowMs: 15 * 60 * 1000, maximum: 5 },
    ]);
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: {
        memberships: { include: { customer: true } },
        globalRoles: { include: { role: true } },
      },
    });
    const validPassword = await verifyPassword(password, user?.passwordHash);
    if (!user || !validPassword) {
      await this.recordFailedLogin(email, ip, user?.id);
      throw new UnauthorizedException('Adresse e-mail ou mot de passe invalide.');
    }
    if (user.status === 'PENDING_VERIFICATION') {
      await this.recordFailedLogin(email, ip, user.id, 'EMAIL_NOT_VERIFIED');
      throw new ForbiddenException('Vérifiez votre adresse e-mail avant de vous connecter.');
    }
    if (user.status !== 'ACTIVE') {
      await this.recordFailedLogin(email, ip, user.id, 'ACCOUNT_SUSPENDED');
      throw new ForbiddenException('Ce compte est suspendu.');
    }
    const isAdmin = user.globalRoles.length > 0;
    const mfaSetupRequired = isAdmin && !user.mfaEnabled;
    let mfaChallenge = false;
    if (isAdmin) {
      assertMfaEncryptionKeyConfigured();
      if (!mfaSetupRequired) {
        const code = typeof body.mfaCode === 'string' ? body.mfaCode.trim() : '';
        if (!code) {
          // Password step succeeded; the MFA code is asked for on a dedicated
          // page. This session can only reach the MFA endpoints until verified.
          mfaChallenge = true;
        } else {
          if (!user.mfaSecretEncrypted) throw new ServiceUnavailableException('Le compte administrateur ne possède pas de secret MFA.');
          const secret = decryptTotpSecret(user.mfaSecretEncrypted);
          const totpStep = matchingTotpStep(secret, code);
          let validTotp = false;
          if (totpStep !== null) {
            const advanced = await this.prisma.user.updateMany({
              where: {
                id: user.id,
                mfaEnabled: true,
                OR: [
                  { mfaLastTotpStep: null },
                  { mfaLastTotpStep: { lt: totpStep } },
                ],
              },
              data: { mfaLastTotpStep: totpStep },
            });
            validTotp = advanced.count === 1;
          }
          const validRecoveryCode = !validTotp && code.length >= 16 && await this.consumeRecoveryCode(user.id, code);
          if (!validTotp && !validRecoveryCode) {
            await this.recordFailedLogin(email, ip, user.id, 'INVALID_ADMIN_MFA');
            throw new UnauthorizedException('Code MFA invalide.');
          }
        }
      }
    }
    await this.prisma.authRateLimit.deleteMany({ where: { key: { in: rateKeys } } });

    const token = createOpaqueToken();
    const authenticatedAt = new Date();
    const pending = mfaSetupRequired || mfaChallenge;
    const expiresAt = new Date(authenticatedAt.getTime() + (pending ? 10 * 60 * 1000 : SESSION_DAYS * 24 * 60 * 60 * 1000));
    const eligibleMemberships = user.memberships.filter((membership) => membership.customer.status === 'ACTIVE');
    const activeCustomerId = !isAdmin && eligibleMemberships.length === 1 ? eligibleMemberships[0].customerId : null;
    const session = await this.prisma.$transaction(async (tx) => {
      const created = await tx.session.create({
        data: {
          userId: user.id,
          activeCustomerId,
          adminMfaVerifiedAt: isAdmin && !pending ? authenticatedAt : null,
          tokenHash: hashToken(token),
          expiresAt,
          userAgent: headerValue(request.headers['user-agent'])?.slice(0, 512),
          ipAddress: clientIp(request),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          customerId: activeCustomerId,
          action: mfaSetupRequired ? 'AUTH_ADMIN_MFA_SETUP_STARTED' : mfaChallenge ? 'AUTH_ADMIN_MFA_CHALLENGE_STARTED' : 'AUTH_LOGIN',
          targetType: 'SESSION',
          targetId: created.id,
          ipAddress: clientIp(request),
          metadata: {},
        },
      });
      return created;
    });
    return {
      token,
      expiresAt: session.expiresAt,
      status: mfaSetupRequired ? 'mfa_setup_required' : mfaChallenge ? 'mfa_required' : 'authenticated',
    };
  }

  /**
   * Second factor for a session created by a password-only login. The pending
   * session is revoked and replaced by a fully verified one so the short
   * 10-minute cookie is not what limits the real session.
   */
  async verifyAdminMfa(
    auth: NonNullable<RequestWithAuth['auth']>,
    input: unknown,
    request: RequestWithAuth,
  ): Promise<{ token: string; expiresAt: Date }> {
    assertMfaEncryptionKeyConfigured();
    const body = record(input);
    const code = requiredString(body.code, 'code', 6, 64, false).trim();
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
      include: { globalRoles: { include: { role: true } } },
    });
    if (!user || user.globalRoles.length === 0 || user.status !== 'ACTIVE') {
      throw new ForbiddenException('Cette vérification est réservée aux administrateurs.');
    }
    if (!user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new ConflictException('Aucune MFA active pour ce compte.');
    }
    const now = new Date();
    const current = await this.prisma.session.findUnique({ where: { id: auth.sessionId } });
    if (!current || current.revokedAt || current.expiresAt <= now || current.adminMfaVerifiedAt) {
      throw new UnauthorizedException('Session de vérification invalide ou expirée.');
    }

    let valid = false;
    if (/^\d{6}$/.test(code)) {
      const secret = decryptTotpSecret(user.mfaSecretEncrypted);
      const totpStep = matchingTotpStep(secret, code);
      if (totpStep !== null) {
        const advanced = await this.prisma.user.updateMany({
          where: {
            id: user.id,
            mfaEnabled: true,
            OR: [
              { mfaLastTotpStep: null },
              { mfaLastTotpStep: { lt: totpStep } },
            ],
          },
          data: { mfaLastTotpStep: totpStep },
        });
        valid = advanced.count === 1;
      }
    } else {
      valid = code.length >= 16 && await this.consumeRecoveryCode(user.id, code);
    }
    if (!valid) {
      await this.prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: 'AUTH_ADMIN_MFA_FAILED',
          targetType: 'SESSION',
          targetId: current.id,
          ipAddress: clientIp(request),
          metadata: {},
        },
      });
      throw new UnauthorizedException('Code MFA invalide.');
    }

    const token = createOpaqueToken();
    const expiresAt = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.session.updateMany({
        where: { id: current.id, userId: user.id, revokedAt: null, adminMfaVerifiedAt: null, expiresAt: { gt: now } },
        data: { revokedAt: now },
      });
      if (session.count !== 1) throw new UnauthorizedException('Session de vérification invalide ou expirée.');
      const created = await tx.session.create({
        data: {
          userId: user.id,
          activeCustomerId: null,
          adminMfaVerifiedAt: now,
          tokenHash: hashToken(token),
          expiresAt,
          userAgent: headerValue(request.headers['user-agent'])?.slice(0, 512),
          ipAddress: clientIp(request),
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: 'AUTH_ADMIN_MFA_VERIFIED',
          targetType: 'SESSION',
          targetId: created.id,
          ipAddress: clientIp(request),
          metadata: {},
        },
      });
    });
    return { token, expiresAt };
  }

  /** Non-consuming validity check so a page never shows a form for a dead link. */
  async linkStatus(tokenInput: unknown, purpose: 'EMAIL_VERIFICATION' | 'PASSWORD_RESET'): Promise<{ valid: boolean }> {
    if (typeof tokenInput !== 'string') return { valid: false };
    const token = tokenInput.trim();
    if (token.length < 40 || token.length > 64) return { valid: false };
    const verification = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: { select: { status: true } } },
    });
    if (!verification || verification.purpose !== purpose || verification.consumedAt || verification.expiresAt <= new Date()) {
      return { valid: false };
    }
    if (purpose === 'PASSWORD_RESET' && verification.user.status !== 'ACTIVE') return { valid: false };
    return { valid: true };
  }

  async beginAdminMfaSetup(auth: NonNullable<RequestWithAuth['auth']>): Promise<{ secret: string; otpauthUri: string }> {
    assertMfaEncryptionKeyConfigured();
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
      include: { globalRoles: { include: { role: true } } },
    });
    if (!user || user.globalRoles.length === 0 || user.status !== 'ACTIVE') {
      throw new ForbiddenException('Cette configuration est réservée aux administrateurs.');
    }
    if (user.mfaEnabled) throw new ConflictException('La MFA est déjà activée pour ce compte.');

    const secret = user.mfaPendingSecretEncrypted
      ? decryptTotpSecret(user.mfaPendingSecretEncrypted)
      : generateTotpSecret();
    if (!user.mfaPendingSecretEncrypted) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { mfaPendingSecretEncrypted: encryptTotpSecret(secret) },
      });
    }
    const issuer = 'VNumber';
    const label = encodeURIComponent(`${issuer}:${user.email}`);
    const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
    await this.prisma.auditLog.create({
      data: {
        actorId: user.id,
        action: 'ADMIN_MFA_SETUP_OPENED',
        targetType: 'USER',
        targetId: user.id,
        metadata: {},
      },
    });
    return { secret, otpauthUri };
  }

  async confirmAdminMfaSetup(auth: NonNullable<RequestWithAuth['auth']>, input: unknown): Promise<{ status: 'enabled'; recoveryCodes: string[] }> {
    const body = record(input);
    const code = requiredString(body.code, 'code', 6, 6, false);
    if (!/^\d{6}$/.test(code)) throw new BadRequestException('Code MFA invalide.');
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
      include: { globalRoles: { include: { role: true } } },
    });
    if (!user || user.globalRoles.length === 0 || user.status !== 'ACTIVE') {
      throw new ForbiddenException('Cette configuration est réservée aux administrateurs.');
    }
    if (user.mfaEnabled || !user.mfaPendingSecretEncrypted) {
      throw new ConflictException('Aucune configuration MFA en attente.');
    }
    const secret = decryptTotpSecret(user.mfaPendingSecretEncrypted);
    const totpStep = matchingTotpStep(secret, code);
    if (totpStep === null) throw new UnauthorizedException('Code MFA invalide.');

    const now = new Date();
    const recoveryCodes = createRecoveryCodes();
    const sessionExpiresAt = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
    await this.prisma.$transaction(async (tx) => {
      const enabled = await tx.user.updateMany({
        where: { id: user.id, mfaEnabled: false, mfaPendingSecretEncrypted: user.mfaPendingSecretEncrypted },
        data: {
          mfaEnabled: true,
          mfaSecretEncrypted: user.mfaPendingSecretEncrypted,
          mfaPendingSecretEncrypted: null,
          mfaRecoveryCodeHashes: recoveryCodes.hashes,
          mfaLastTotpStep: totpStep,
        },
      });
      if (enabled.count !== 1) throw new ConflictException('La configuration MFA a été modifiée. Recommencez.');
      const session = await tx.session.updateMany({
        where: { id: auth.sessionId, userId: user.id, revokedAt: null, adminMfaVerifiedAt: null, expiresAt: { gt: now } },
        data: { adminMfaVerifiedAt: now, expiresAt: sessionExpiresAt },
      });
      if (session.count !== 1) throw new UnauthorizedException('La session de configuration MFA a expiré.');
      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: 'ADMIN_MFA_ENABLED',
          targetType: 'USER',
          targetId: user.id,
          metadata: { recoveryCodesIssued: recoveryCodes.codes.length },
        },
      });
    });
    return { status: 'enabled', recoveryCodes: recoveryCodes.codes };
  }

  private async consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
    const normalized = code.replace(/-/g, '').toUpperCase();
    if (!/^[A-Z2-7]{20}$/.test(normalized)) return false;
    const hash = hashRecoveryCode(normalized);
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "User"
      SET "mfaRecoveryCodeHashes" = array_remove("mfaRecoveryCodeHashes", ${hash})
      WHERE "id" = ${userId}::uuid
        AND ${hash} = ANY("mfaRecoveryCodeHashes")
      RETURNING "id"
    `;
    return rows.length === 1;
  }

  async logout(auth: NonNullable<RequestWithAuth['auth']>): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.session.updateMany({
        where: { id: auth.sessionId, userId: auth.userId, revokedAt: null },
        data: { revokedAt: now },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: auth.userId,
          customerId: auth.customerId,
          action: 'AUTH_LOGOUT',
          targetType: 'SESSION',
          targetId: auth.sessionId,
          metadata: {},
        },
      }),
    ]);
  }

  async selectCustomer(auth: NonNullable<RequestWithAuth['auth']>, input: unknown): Promise<{ customerId: string }> {
    const body = record(input);
    const customerId = requiredString(body.customerId, 'customerId', 36, 36, false);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(customerId)) {
      throw new BadRequestException('Champ customerId invalide.');
    }
    // `select-customer` is the only authenticated route that receives a
    // customerId from the client. It is validated against membership and always
    // answers 404 for a workspace the user cannot see, so ids cannot be probed.
    const membership = await this.prisma.membership.findUnique({
      where: { userId_customerId: { userId: auth.userId, customerId } },
      include: { customer: true },
    });
    if (!membership || membership.customer.status !== 'ACTIVE') {
      throw new NotFoundException('Espace client introuvable.');
    }

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.session.updateMany({
        where: { id: auth.sessionId, userId: auth.userId, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { activeCustomerId: customerId },
      });
      if (updated.count !== 1) throw new UnauthorizedException('Session invalide ou expirée.');
      await tx.auditLog.create({
        data: {
          actorId: auth.userId,
          customerId,
          action: 'AUTH_CUSTOMER_SELECTED',
          targetType: 'CUSTOMER',
          targetId: customerId,
          metadata: {},
        },
      });
    });
    return { customerId };
  }

  async getProfile(userId: string): Promise<unknown> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        emailVerifiedAt: true,
        mfaEnabled: true,
        memberships: {
          select: {
            customerId: true,
            role: { select: { name: true } },
            customer: { select: { name: true, status: true, countryCode: true } },
          },
        },
        globalRoles: { select: { role: { select: { name: true } } } },
      },
    });
    if (!user) throw new UnauthorizedException('Session invalide.');
    return {
      ...user,
      memberships: user.memberships.map(({ customerId, role, customer }) => ({
        customerId,
        role: role.name,
        customer,
      })),
      globalRoles: user.globalRoles.map(({ role }) => role.name),
    };
  }

  private async enforceRateLimit(limits: Array<{ scope: string; subject: string; windowMs: number; maximum: number }>): Promise<string[]> {
    const now = Date.now();
    const keys = limits.map(({ scope, subject, windowMs }) => {
      const bucket = Math.floor(now / windowMs);
      return hashToken(`${scope}:${subject}:${bucket}`);
    });
    await this.prisma.authRateLimit.deleteMany({ where: { windowExpiresAt: { lte: new Date(now) } } });

    const counts = await Promise.all(limits.map(async (limit, index) => {
      const expiresAt = new Date((Math.floor(now / limit.windowMs) + 1) * limit.windowMs);
      const rows = await this.prisma.$queryRaw<Array<{ attempts: number }>>`
        INSERT INTO "AuthRateLimit" ("key", "attempts", "windowExpiresAt", "updatedAt")
        VALUES (${keys[index]}, 1, ${expiresAt}, NOW())
        ON CONFLICT ("key") DO UPDATE
          SET "attempts" = "AuthRateLimit"."attempts" + 1,
              "updatedAt" = NOW()
        RETURNING "attempts"
      `;
      return rows[0]?.attempts ?? limit.maximum + 1;
    }));

    if (counts.some((count, index) => count > limits[index].maximum)) {
      await this.prisma.auditLog.create({
        data: {
          action: 'AUTH_RATE_LIMITED',
          targetType: 'AUTHENTICATION',
          metadata: { scopes: limits.map((limit) => limit.scope) },
        },
      });
      throw new HttpException('Trop de tentatives. Réessayez après le délai indiqué.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return keys;
  }

  private async recordFailedLogin(email: string, ipAddress: string, userId?: string, reason = 'INVALID_CREDENTIALS'): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: userId,
        action: 'AUTH_LOGIN_FAILED',
        targetType: 'AUTHENTICATION',
        targetId: userId,
        ipAddress,
        metadata: { emailHash: hashToken(email), reason },
      },
    });
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Corps de requête invalide.');
  return value as Record<string, unknown>;
}

function requiredString(value: unknown, field: string, minimum: number, maximum: number, trim = true): string {
  if (typeof value !== 'string') throw new BadRequestException(`Champ ${field} invalide.`);
  const result = trim ? value.trim() : value;
  if (result.length < minimum || result.length > maximum) throw new BadRequestException(`Champ ${field} invalide.`);
  return result;
}

function normalizedEmail(value: unknown): string {
  const email = requiredString(value, 'email', 3, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Adresse e-mail invalide.');
  return email;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function clientIp(request: RequestWithAuth): string | undefined {
  const value = request.ip ?? request.socket?.remoteAddress;
  return value?.slice(0, 64);
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2002';
}
