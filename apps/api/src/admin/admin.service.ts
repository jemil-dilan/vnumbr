import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type PaymentStatus, type WebhookStatus } from '../generated/prisma/client.js';
import { AuthContext } from '../auth/auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { config } from '../config/configuration.js';
import { COUNTRY_NAMES } from '../integrations/telephony/country-catalog.js';
import { isKnownCountryCode } from '../integrations/telephony/country-map.js';
import { CORE_VARIABLE_NAMES } from '../config/env.validation.js';
import { findIntegration, integrationStatus, INTEGRATION_DEFINITIONS, isIntegrationSecretVariable, type IntegrationName } from '../config/integrations.js';
import { ProviderCredentialsService } from '../integrations/provider-credentials.service.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly providerCredentials: ProviderCredentialsService,
  ) {}

  async dashboard(auth: AuthContext) {
    assertRole(auth, READ_ROLES);
    const [customers, activeCustomers, users, activeNumbers, availableNumbers, activeRentals, transactionTotals, ordersByStatus, failedProvisioning, openTickets] = await Promise.all([
      this.prisma.customer.count(),
      this.prisma.customer.count({ where: { status: 'ACTIVE' } }),
      this.prisma.user.count(),
      this.prisma.phoneNumber.count({ where: { status: 'ACTIVE' } }),
      this.prisma.phoneNumber.count({ where: { status: 'AVAILABLE' } }),
      this.prisma.rentalSubscription.count({ where: { status: 'ACTIVE' } }),
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: { status: 'SUCCEEDED' },
        _sum: { amount: true },
      }),
      this.prisma.order.groupBy({
        by: ['status'],
        _count: { status: true },
      }),
      this.prisma.rentalSubscription.count({ where: { status: 'FAILED' } }),
      this.prisma.supportTicket.count({ where: { status: { in: ['OPEN', 'ANSWERED'] } } }),
    ]);

    const statusCounts: Record<string, number> = {};
    for (const row of ordersByStatus) statusCounts[row.status] = row._count.status;

    return {
      counts: { customers, activeCustomers, users, activeNumbers, availableNumbers, activeRentals },
      ordersByStatus: statusCounts,
      failedProvisioning,
      openTickets,
      successfulPaymentsByCurrency: transactionTotals.map((row) => ({
        currency: row.currency,
        total: row._sum.amount?.toFixed(2) ?? '0.00',
      })),
    };
  }

  async integrationOverview(auth: AuthContext) {
    assertRole(auth, READ_ROLES);
    // Per-integration stored set: an encrypted credential (D-017) counts as a
    // present variable. The response carries variable names and rotation
    // timestamps only — never a secret value.
    const integrations = INTEGRATION_DEFINITIONS.map((definition) => {
      const stored = new Set(this.providerCredentials.storedVariables(definition.name));
      return {
        ...integrationStatus(definition, process.env, config.integrationMode, stored),
        storedDetails: this.providerCredentials.storedDetails(definition.name),
      };
    });
    return {
      environment: config.nodeEnv,
      mode: config.integrationMode,
      salesEnabled: config.salesEnabled,
      currencies: config.supportedCurrencies,
      integrations,
      core: CORE_VARIABLE_NAMES.map((name) => ({
        name,
        configured: Boolean(process.env[name]?.trim()),
        requiredInProduction: name !== 'REDIS_URL',
      })),
    };
  }

  /** Stores or rotates one provider secret from the admin integrations screen (D-017). */
  async updateIntegrationSecret(auth: AuthContext, name: string, variable: string, input: unknown, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    const definition = this.integrationSecretTarget(name, variable);
    const body = objectInput(input);
    if (typeof body.value !== 'string' || body.value.trim().length === 0) {
      throw new BadRequestException('La valeur du secret est obligatoire.');
    }
    await this.providerCredentials.store(definition.name, variable, body.value, auth.userId);

    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        action: 'PROVIDER_KEY_ROTATED',
        targetType: 'INTEGRATION',
        targetId: definition.name,
        // Variable name only — no key material ever reaches the audit log.
        metadata: { variable },
        ipAddress: requestIp?.slice(0, 64),
      },
    });

    return this.integrationSecretStatus(definition.name, variable);
  }

  /** Removes a stored provider secret; the adapter falls back to the environment. */
  async removeIntegrationSecret(auth: AuthContext, name: string, variable: string, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    const definition = this.integrationSecretTarget(name, variable);
    if (!this.providerCredentials.hasStored(definition.name, variable)) {
      throw new NotFoundException('Aucun secret stocké pour cette variable.');
    }
    await this.providerCredentials.remove(definition.name, variable);

    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        action: 'PROVIDER_KEY_REMOVED',
        targetType: 'INTEGRATION',
        targetId: definition.name,
        metadata: { variable },
        ipAddress: requestIp?.slice(0, 64),
      },
    });

    return this.integrationSecretStatus(definition.name, variable);
  }

  private integrationSecretTarget(name: string, variable: string) {
    const definition = findIntegration(name);
    if (!definition) throw new NotFoundException('Intégration inconnue.');
    if (!isIntegrationSecretVariable(definition.name as IntegrationName, variable)) {
      throw new BadRequestException('Cette variable n’est pas un secret gérable ici.');
    }
    return definition;
  }

  private integrationSecretStatus(name: IntegrationName, variable: string) {
    const definition = findIntegration(name);
    if (!definition) throw new NotFoundException('Intégration inconnue.');
    const stored = new Set(this.providerCredentials.storedVariables(definition.name));
    return {
      integration: definition.name,
      variable,
      updatedAt: this.providerCredentials.storedDetails(definition.name).find((entry) => entry.variable === variable)?.updatedAt ?? null,
      status: integrationStatus(definition, process.env, config.integrationMode, stored),
    };
  }

  async testIntegration(auth: AuthContext, name: string, requestIp?: string) {
    assertRole(auth, new Set(['SUPER_ADMIN', 'ADMIN']));
    const definition = findIntegration(name);
    if (!definition) throw new NotFoundException('Intégration inconnue.');

    const stored = new Set(this.providerCredentials.storedVariables(definition.name));
    const status = integrationStatus(definition, process.env, config.integrationMode, stored);
    let result: { status: 'ok' | 'missing' | 'configured'; detail: string; missing?: string[] };
    if (config.integrationMode === 'mock') {
      result = { status: 'ok', detail: 'Mode démonstration : aucun appel externe n’est effectué.' };
    } else if (!status.configured) {
      result = {
        status: 'missing',
        missing: status.missing,
        detail: 'Les variables listées doivent être renseignées côté serveur avant ce test.',
      };
    } else {
      result = {
        status: 'configured',
        detail: 'Variables présentes. Le test de connexion sera activé avec l’adaptateur de cette intégration.',
      };
    }

    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        action: 'INTEGRATION_TEST',
        targetType: 'INTEGRATION',
        targetId: definition.name,
        metadata: { status: result.status },
        ipAddress: requestIp?.slice(0, 64),
      },
    });

    return {
      name: definition.name,
      label: definition.label,
      mode: config.integrationMode,
      ...result,
    };
  }

  async listCountryRules(auth: AuthContext) {
    assertRole(auth, READ_ROLES);
    const rules = await this.prisma.countryRule.findMany();
    const byCountry = new Map(rules.map((rule) => [rule.countryCode, rule]));
    // Every ISO-3166-1 country can be configured: provider catalogues are not
    // limited to the launch markets and DIDWW/PVACodes may expose any of them.
    return [...COUNTRY_NAMES]
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((country) => ({
        countryCode: country.code,
        countryName: country.fr,
        callingCode: byCountry.get(country.code)?.callingCode ?? '',
        rule: byCountry.get(country.code) ?? null,
      }));
  }

  async updateCountryRule(auth: AuthContext, countryCode: string, input: unknown, requestIp?: string) {
    assertRole(auth, new Set(['SUPER_ADMIN']));
    const code = countryCode.trim().toUpperCase();
    if (!isKnownCountryCode(code)) throw new BadRequestException('Code pays ISO-2 inconnu.');
    const body = objectInput(input);
    const enabled = body.enabled;
    if (typeof enabled !== 'boolean') throw new BadRequestException('Le champ enabled est obligatoire.');
    const existing = await this.prisma.countryRule.findUnique({ where: { countryCode: code } });
    const commercialApprovalReference = optionalText(body.commercialApprovalReference, existing?.commercialApprovalReference ?? null, 3, 200);
    const commercialApprovedAt = optionalDate(body.commercialApprovedAt, existing?.commercialApprovedAt ?? null);
    const regulatoryApprovedAt = optionalDate(body.regulatoryApprovedAt, existing?.regulatoryApprovedAt ?? null);
    const providerCapabilitiesVerifiedAt = optionalDate(body.providerCapabilitiesVerifiedAt, existing?.providerCapabilitiesVerifiedAt ?? null);
    const requiredDocuments = optionalJsonArray(body.requiredDocuments, existing?.requiredDocuments ?? []);
    const smsRules = optionalJsonObject(body.smsRules, existing?.smsRules ?? {});
    const voiceRules = optionalJsonObject(body.voiceRules, existing?.voiceRules ?? {});
    const oldRental = asJsonRecord(existing?.rentalRules);
    const monthlyMarkup = optionalPrice(body.monthlyMarkup, oldRental.monthlyMarkup);
    const minimumMonths = optionalBoundedInteger(body.minimumMonths, oldRental.minimumMonths, 1, 24, 1);
    const noticeDays = optionalBoundedInteger(body.noticeDays, oldRental.noticeDays, 0, 90, null);
    const automaticRenewal = body.automaticRenewal === undefined ? oldRental.automaticRenewal === true : body.automaticRenewal;
    if (typeof automaticRenewal !== 'boolean') throw new BadRequestException('automaticRenewal doit être un booléen.');
    const rentalRules: Prisma.InputJsonObject = { monthlyMarkup, minimumMonths, noticeDays, automaticRenewal };

    if (enabled && (!commercialApprovalReference || !commercialApprovedAt || !regulatoryApprovedAt || !providerCapabilitiesVerifiedAt || !monthlyMarkup)) {
      throw new ConflictException('L’activation exige une référence commerciale, les trois validations et un prix mensuel configuré.');
    }

    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const data = {
        callingCode: existing?.callingCode ?? '',
        enabled,
        commercialApprovalReference,
        commercialApprovedAt,
        regulatoryApprovedAt,
        providerCapabilitiesVerifiedAt,
        allowedNumberTypes: ['MOBILE'] as Prisma.InputJsonArray,
        requiredDocuments,
        smsRules,
        voiceRules,
        rentalRules,
        reviewedAt: now,
        reviewedBy: auth.userId,
      };
      const saved = await tx.countryRule.upsert({ where: { countryCode: code }, create: { countryCode: code, ...data }, update: data });
      await tx.auditLog.create({
        data: {
          actorId: auth.userId,
          action: 'ADMIN_COUNTRY_RULE_UPDATED',
          targetType: 'COUNTRY_RULE',
          targetId: code,
          metadata: {
            enabled: saved.enabled,
            commercialApproved: saved.commercialApprovedAt !== null,
            regulatoryApproved: saved.regulatoryApprovedAt !== null,
            providerCapabilitiesVerified: saved.providerCapabilitiesVerifiedAt !== null,
          },
          ipAddress: requestIp,
        },
      });
      return { countryCode: saved.countryCode, enabled: saved.enabled, reviewedAt: saved.reviewedAt };
    });
  }

  async listCustomers(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
    const page = positiveInteger(query.page, 1, 100_000);
    const pageSize = positiveInteger(query.pageSize, 25, 100);
    const where: Prisma.CustomerWhereInput = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { billingEmail: { contains: search, mode: 'insensitive' } },
            { memberships: { some: { user: { OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
            ] } } } },
          ],
        }
      : {};

    const [total, items] = await Promise.all([
      this.prisma.customer.count({ where }),
      this.prisma.customer.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          name: true,
          status: true,
          billingEmail: true,
          countryCode: true,
          createdAt: true,
          memberships: { select: { user: { select: { id: true, name: true, email: true, status: true, globalRoles: { select: { role: { select: { name: true } } } } } }, role: { select: { name: true } } } },
          _count: { select: { assignments: true, rentals: true, payments: true, supportTickets: true } },
        },
      }),
    ]);
    return { items, page, pageSize, total };
  }

  async setCustomerStatus(auth: AuthContext, customerId: string, input: unknown, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(customerId)) {
      throw new BadRequestException('Identifiant client invalide.');
    }
    const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const status = body.status;
    if (status !== 'ACTIVE' && status !== 'SUSPENDED') {
      throw new BadRequestException('Le statut demandé doit être ACTIVE ou SUSPENDED.');
    }

    return this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({ where: { id: customerId }, select: { id: true, name: true, status: true } });
      if (!customer) throw new NotFoundException('Client introuvable.');
      const changed = await tx.customer.updateMany({ where: { id: customer.id, status: customer.status }, data: { status } });
      if (changed.count !== 1) throw new ConflictException('Le statut client a changé pendant cette opération. Actualisez la page.');
      const updated = await tx.customer.findUniqueOrThrow({ where: { id: customer.id }, select: { id: true, name: true, status: true } });
      await tx.auditLog.create({
        data: {
          actorId: auth.userId,
          customerId: customer.id,
          action: status === 'SUSPENDED' ? 'ADMIN_CUSTOMER_SUSPENDED' : 'ADMIN_CUSTOMER_REACTIVATED',
          targetType: 'CUSTOMER',
          targetId: customer.id,
          metadata: { previousStatus: customer.status, newStatus: status },
          ipAddress: requestIp,
        },
      });
      return updated;
    });
  }

  async setUserStatus(auth: AuthContext, userId: string, input: unknown, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      throw new BadRequestException('Identifiant utilisateur invalide.');
    }
    const body = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    const status = body.status;
    if (status !== 'ACTIVE' && status !== 'SUSPENDED') {
      throw new BadRequestException('Le statut demandé doit être ACTIVE ou SUSPENDED.');
    }
    if (auth.userId === userId && status === 'SUSPENDED') {
      throw new ConflictException('Un administrateur ne peut pas suspendre sa propre session.');
    }

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, name: true, email: true, status: true, globalRoles: { select: { role: { select: { name: true } } } } },
      });
      if (!user) throw new NotFoundException('Utilisateur introuvable.');
      if (user.status === 'PENDING_VERIFICATION') {
        throw new ConflictException('Un compte non vérifié ne peut pas être activé ou suspendu depuis cette action.');
      }
      const targetIsSuperAdmin = user.globalRoles.some(({ role }) => role.name === 'SUPER_ADMIN');
      if (targetIsSuperAdmin && !auth.globalRoles.includes('SUPER_ADMIN')) {
        throw new ForbiddenException('Seul un Super Admin peut modifier un autre compte Super Admin.');
      }
      if (targetIsSuperAdmin && status === 'SUSPENDED') {
        // Serialize super-admin suspensions so two concurrent requests cannot disable the last active one.
        await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(482910237)`);
        const activeSuperAdmins = await tx.user.count({
          where: { status: 'ACTIVE', globalRoles: { some: { role: { name: 'SUPER_ADMIN' } } } },
        });
        if (activeSuperAdmins <= 1) throw new ConflictException('Le dernier Super Admin actif ne peut pas être suspendu.');
      }

      const changed = await tx.user.updateMany({ where: { id: user.id, status: user.status }, data: { status } });
      if (changed.count !== 1) throw new ConflictException('Le statut utilisateur a changé pendant cette opération. Actualisez la page.');
      if (status === 'SUSPENDED') {
        await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      const updated = await tx.user.findUniqueOrThrow({ where: { id: user.id }, select: { id: true, name: true, email: true, status: true } });
      await tx.auditLog.create({
        data: {
          actorId: auth.userId,
          action: status === 'SUSPENDED' ? 'ADMIN_USER_SUSPENDED' : 'ADMIN_USER_REACTIVATED',
          targetType: 'USER',
          targetId: user.id,
          metadata: { previousStatus: user.status, newStatus: status },
          ipAddress: requestIp,
        },
      });
      return updated;
    });
  }

  // ── Admin payment list ────────────────────────────────────────────────────

  async listPayments(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const page = positiveInteger(query.page, 1, 100_000);
    const pageSize = positiveInteger(query.pageSize, 25, 100);
    const status = typeof query.status === 'string' && query.status.trim() ? query.status.trim() : undefined;
    const currency = typeof query.currency === 'string' && query.currency.trim() ? query.currency.trim().toUpperCase() : undefined;
    const provider = typeof query.provider === 'string' && query.provider.trim() ? query.provider.trim() : undefined;

    const where: Prisma.PaymentWhereInput = {
      ...(status ? { status: status as PaymentStatus } : {}),
      ...(currency ? { currency } : {}),
      ...(provider ? { provider } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.payment.count({ where }),
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          customerId: true,
          provider: true,
          providerReference: true,
          idempotencyKey: true,
          status: true,
          amount: true,
          currency: true,
          method: true,
          purpose: true,
          failureCode: true,
          createdAt: true,
          updatedAt: true,
          customer: { select: { id: true, name: true, billingEmail: true } },
        },
      }),
    ]);

    return {
      items: items.map((payment) => ({
        ...payment,
        amount: payment.amount.toFixed(2),
        // Never expose metadata which may contain checkout URLs with tokens.
      })),
      page,
      pageSize,
      total,
    };
  }

  async getPayment(auth: AuthContext, paymentId: string) {
    assertRole(auth, READ_ROLES);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(paymentId)) {
      throw new BadRequestException('Identifiant de paiement invalide.');
    }
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        customerId: true,
        provider: true,
        providerReference: true,
        idempotencyKey: true,
        status: true,
        amount: true,
        currency: true,
        method: true,
        purpose: true,
        failureCode: true,
        createdAt: true,
        updatedAt: true,
        customer: { select: { id: true, name: true, billingEmail: true } },
      },
    });
    if (!payment) throw new NotFoundException('Paiement introuvable.');
    return { ...payment, amount: payment.amount.toFixed(2) };
  }

  // ── Admin webhook list ────────────────────────────────────────────────────

  async listWebhooks(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const page = positiveInteger(query.page, 1, 100_000);
    const pageSize = positiveInteger(query.pageSize, 25, 100);
    const status = typeof query.status === 'string' && query.status.trim() ? query.status.trim() : undefined;
    const provider = typeof query.provider === 'string' && query.provider.trim() ? query.provider.trim() : undefined;

    const where: Prisma.PaymentWebhookWhereInput = {
      ...(status ? { status: status as WebhookStatus } : {}),
      ...(provider ? { provider } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.paymentWebhook.count({ where }),
      this.prisma.paymentWebhook.findMany({
        where,
        orderBy: { receivedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          provider: true,
          eventId: true,
          signatureValid: true,
          status: true,
          attempts: true,
          nextRetryAt: true,
          receivedAt: true,
          processedAt: true,
          error: true,
          // payload intentionally omitted — may contain provider-specific data
        },
      }),
    ]);

    return { items, page, pageSize, total };
  }

  async getWebhook(auth: AuthContext, webhookId: string) {
    assertRole(auth, READ_ROLES);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(webhookId)) {
      throw new BadRequestException('Identifiant de webhook invalide.');
    }
    const webhook = await this.prisma.paymentWebhook.findUnique({
      where: { id: webhookId },
      select: {
        id: true,
        provider: true,
        eventId: true,
        signatureValid: true,
        status: true,
        attempts: true,
        nextRetryAt: true,
        receivedAt: true,
        processedAt: true,
        error: true,
        // payload intentionally omitted from the admin read path
      },
    });
    if (!webhook) throw new NotFoundException('Webhook introuvable.');
    return webhook;
  }

  /**
   * Requeue a FAILED webhook for immediate retry by clearing nextRetryAt.
   * The worker will pick it up on the next tick. This is an admin-only action
   * and is audited.
   */
  async requeueWebhook(auth: AuthContext, webhookId: string, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(webhookId)) {
      throw new BadRequestException('Identifiant de webhook invalide.');
    }
    const webhook = await this.prisma.paymentWebhook.findUnique({ where: { id: webhookId } });
    if (!webhook) throw new NotFoundException('Webhook introuvable.');
    if (webhook.status !== 'FAILED') {
      throw new ConflictException('Seul un webhook en état FAILED peut être remis en file.');
    }

    const updated = await this.prisma.paymentWebhook.update({
      where: { id: webhookId },
      data: { nextRetryAt: new Date(), error: null },
      select: { id: true, status: true, provider: true, eventId: true, attempts: true, nextRetryAt: true },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        action: 'ADMIN_WEBHOOK_REQUEUED',
        targetType: 'PAYMENT_WEBHOOK',
        targetId: webhookId,
        metadata: { provider: webhook.provider, eventId: webhook.eventId, previousAttempts: webhook.attempts },
        ipAddress: requestIp?.slice(0, 64),
      },
    });

    return updated;
  }
}

function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) throw new ForbiddenException('Accès administrateur requis.');
}

function positiveInteger(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const number = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < 1 || number > max) throw new BadRequestException('Paramètres de pagination invalides.');
  return number;
}

function objectInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('Objet de configuration invalide.');
  return value as Record<string, unknown>;
}

function optionalText(value: unknown, existing: string | null, min: number, max: number): string | null {
  if (value === undefined) return existing;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length < min || value.trim().length > max) {
    throw new BadRequestException('Référence commerciale invalide.');
  }
  return value.trim();
}

function optionalDate(value: unknown, existing: Date | null): Date | null {
  if (value === undefined) return existing;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value)) {
    throw new BadRequestException('Date de validation invalide.');
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date > new Date()) throw new BadRequestException('La date de validation doit être valide et ne pas être future.');
  return date;
}

function optionalJsonArray(value: unknown, existing: Prisma.JsonValue): Prisma.InputJsonArray {
  if (value === undefined) return existing as Prisma.InputJsonArray;
  if (!Array.isArray(value) || value.length > 20) throw new BadRequestException('La liste de documents doit contenir au plus 20 éléments.');
  const documents = value.map((entry) => {
    const item = objectInput(entry);
    const type = typeof item.type === 'string' ? item.type.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    if (!/^[A-Z0-9_-]{2,50}$/i.test(type) || description.length < 2 || description.length > 200) {
      throw new BadRequestException('Type ou description de document invalide.');
    }
    return { type, description };
  });
  return documents as Prisma.InputJsonArray;
}

function optionalJsonObject(value: unknown, existing: Prisma.JsonValue): Prisma.InputJsonObject {
  const candidate = value === undefined ? existing : value;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new BadRequestException('Les règles doivent être un objet JSON.');
  if (JSON.stringify(candidate).length > 8_000) throw new BadRequestException('Les règles dépassent la taille autorisée.');
  return JSON.parse(JSON.stringify(candidate)) as Prisma.InputJsonObject;
}

function optionalPrice(value: unknown, existing: unknown): string | null {
  const candidate = value === undefined ? existing : value;
  if (candidate === null || candidate === undefined || candidate === '') return null;
  if ((typeof candidate !== 'string' && typeof candidate !== 'number') || !/^\d{1,6}(?:\.\d{1,2})?$/.test(String(candidate))) {
    throw new BadRequestException('Majoration mensuelle EUR invalide.');
  }
  return String(candidate);
}

function optionalBoundedInteger(value: unknown, existing: unknown, min: number, max: number, fallback: number | null): number | null {
  const candidate = value === undefined ? existing : value;
  if (candidate === null || candidate === undefined || candidate === '') return fallback;
  const number = typeof candidate === 'number' || typeof candidate === 'string' ? Number(candidate) : NaN;
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new BadRequestException('Condition de location numérique invalide.');
  return number;
}

function asJsonRecord(value: Prisma.JsonValue | undefined): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
