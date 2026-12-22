import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type InventoryStatus, type PriceRuleProduct, Prisma } from '../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { PricingProduct, RoundingMode } from './pricing.types.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROUNDING_MODES = new Set<string>([
  'NONE', 'UP', 'NEAREST_0_05', 'UP_0_05', 'NEAREST_0_10', 'UP_0_10', 'NEAREST_0_50', 'UP_0_50',
]);
const PRODUCTS = new Set<string>(['INSTANT', 'RENTAL']);
const PROVIDERS = new Set<string>(['PVACODES', 'DIDWW']);

function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((r) => allowed.has(r))) {
    throw new ForbiddenException('Accès administrateur requis.');
  }
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new BadRequestException(`${field} invalide.`);
  }
  return value;
}

function objectInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Corps de requête invalide.');
  }
  return value as Record<string, unknown>;
}

function requireDecimal(value: unknown, field: string, min = 0, max = 9999): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^\d{1,6}(\.\d{1,8})?$/.test(String(value))) {
    throw new BadRequestException(`${field} doit être un nombre décimal valide.`);
  }
  const num = Number(value);
  if (num < min || num > max) throw new BadRequestException(`${field} doit être entre ${min} et ${max}.`);
  return String(value);
}

function optionalDecimal(value: unknown, existing: string | null, field: string): string | null {
  if (value === undefined) return existing;
  if (value === null || value === '') return null;
  return requireDecimal(value, field);
}

@Injectable()
export class AdminPricingService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Price rules ────────────────────────────────────────────────────────────

  async listRules(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const product = typeof query.product === 'string' ? query.product.trim().toUpperCase() : undefined;
    const currency = typeof query.currency === 'string' ? query.currency.trim().toUpperCase() : undefined;
    const enabled = query.enabled === 'true' ? true : query.enabled === 'false' ? false : undefined;

    const rules = await this.prisma.priceRule.findMany({
      where: {
        ...(product ? { product: product as PriceRuleProduct } : {}),
        ...(currency ? { currency } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
      },
      orderBy: [{ product: 'asc' }, { countryCode: 'asc' }, { currency: 'asc' }],
    });
    return {
      items: rules.map((r) => ({
        id: r.id,
        product: r.product,
        countryCode: r.countryCode,
        provider: r.provider,
        currency: r.currency,
        markupPercent: r.markupPercent.toFixed(4),
        fixedFee: r.fixedFee.toFixed(2),
        minimumMargin: r.minimumMargin?.toFixed(2) ?? null,
        taxPercent: r.taxPercent.toFixed(4),
        rounding: r.rounding,
        enabled: r.enabled,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
    };
  }

  async createRule(auth: AuthContext, body: unknown, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    const input = objectInput(body);

    const product = typeof input.product === 'string' ? input.product.trim().toUpperCase() : '';
    if (!PRODUCTS.has(product)) throw new BadRequestException('product doit être INSTANT ou RENTAL.');

    const provider = typeof input.provider === 'string' ? input.provider.trim().toUpperCase() : '';
    if (!PROVIDERS.has(provider)) throw new BadRequestException('provider doit être PVACODES ou DIDWW.');

    const countryCode = typeof input.countryCode === 'string' ? input.countryCode.trim().toUpperCase() : '';
    if (!/^[A-Z]{2}$/.test(countryCode)) throw new BadRequestException('countryCode invalide.');

    const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : '';
    if (!/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('currency invalide.');

    const markupPercent = requireDecimal(input.markupPercent, 'markupPercent', 0, 500);
    const fixedFee = requireDecimal(input.fixedFee ?? '0', 'fixedFee', 0, 1000);
    const minimumMargin = optionalDecimal(input.minimumMargin, null, 'minimumMargin');
    const taxPercent = requireDecimal(input.taxPercent ?? '0', 'taxPercent', 0, 100);
    const rounding = typeof input.rounding === 'string' && ROUNDING_MODES.has(input.rounding.toUpperCase())
      ? input.rounding.toUpperCase() as RoundingMode
      : 'NONE' as RoundingMode;
    const enabled = input.enabled !== false;

    // Unique constraint: (product, countryCode, provider, currency)
    const existing = await this.prisma.priceRule.findUnique({
      where: { product_countryCode_provider_currency: { product: product as PricingProduct, countryCode, provider, currency } },
    });
    if (existing) throw new ConflictException('Une règle pour ce produit / pays / fournisseur / devise existe déjà.');

    const rule = await this.prisma.priceRule.create({
      data: {
        product: product as PricingProduct,
        provider,
        countryCode,
        currency,
        markupPercent,
        fixedFee,
        minimumMargin,
        taxPercent,
        rounding,
        enabled,
      },
    });
    await this.audit(auth, 'ADMIN_PRICE_RULE_CREATED', rule.id, { product, countryCode, provider, currency, enabled }, requestIp);
    return this.ruleSnapshot(rule);
  }

  async updateRule(auth: AuthContext, ruleId: string, body: unknown, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    requireUuid(ruleId, 'ruleId');
    const input = objectInput(body);

    const rule = await this.prisma.priceRule.findUnique({ where: { id: ruleId } });
    if (!rule) throw new NotFoundException('Règle tarifaire introuvable.');

    const markupPercent = input.markupPercent !== undefined
      ? requireDecimal(input.markupPercent, 'markupPercent', 0, 500)
      : rule.markupPercent.toString();
    const fixedFee = input.fixedFee !== undefined
      ? requireDecimal(input.fixedFee, 'fixedFee', 0, 1000)
      : rule.fixedFee.toString();
    const minimumMargin = optionalDecimal(input.minimumMargin, rule.minimumMargin?.toString() ?? null, 'minimumMargin');
    const taxPercent = input.taxPercent !== undefined
      ? requireDecimal(input.taxPercent, 'taxPercent', 0, 100)
      : rule.taxPercent.toString();
    const rounding = typeof input.rounding === 'string' && ROUNDING_MODES.has(input.rounding.toUpperCase())
      ? input.rounding.toUpperCase() as RoundingMode
      : rule.rounding as RoundingMode;
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : rule.enabled;

    const updated = await this.prisma.priceRule.update({
      where: { id: ruleId },
      data: { markupPercent, fixedFee, minimumMargin, taxPercent, rounding, enabled },
    });
    await this.audit(auth, 'ADMIN_PRICE_RULE_UPDATED', ruleId, { enabled, markupPercent, fixedFee }, requestIp);
    return this.ruleSnapshot(updated);
  }

  // ── FX rates ───────────────────────────────────────────────────────────────

  async listFxRates(auth: AuthContext) {
    assertRole(auth, READ_ROLES);
    const rates = await this.prisma.fxRate.findMany({
      orderBy: [{ baseCurrency: 'asc' }, { quoteCurrency: 'asc' }, { effectiveAt: 'desc' }],
    });
    return {
      items: rates.map((r) => ({
        id: r.id,
        baseCurrency: r.baseCurrency,
        quoteCurrency: r.quoteCurrency,
        rate: r.rate.toFixed(8),
        source: r.source,
        effectiveAt: r.effectiveAt.toISOString(),
        expiresAt: r.expiresAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async createFxRate(auth: AuthContext, body: unknown, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    const input = objectInput(body);

    const baseCurrency = typeof input.baseCurrency === 'string' ? input.baseCurrency.trim().toUpperCase() : '';
    const quoteCurrency = typeof input.quoteCurrency === 'string' ? input.quoteCurrency.trim().toUpperCase() : '';
    if (!/^[A-Z]{3}$/.test(baseCurrency)) throw new BadRequestException('baseCurrency invalide.');
    if (!/^[A-Z]{3}$/.test(quoteCurrency)) throw new BadRequestException('quoteCurrency invalide.');
    if (baseCurrency === quoteCurrency) throw new BadRequestException('baseCurrency et quoteCurrency doivent être différents.');

    const rate = requireDecimal(input.rate, 'rate', 0.000001, 999999);
    const source = typeof input.source === 'string' ? input.source.trim().slice(0, 80) : 'ADMIN';
    const effectiveAt = parseDate(input.effectiveAt, 'effectiveAt') ?? new Date();
    const expiresAt = input.expiresAt !== undefined ? parseDate(input.expiresAt, 'expiresAt') : null;

    const created = await this.prisma.fxRate.create({
      data: { baseCurrency, quoteCurrency, rate, source, effectiveAt, expiresAt },
    });
    await this.audit(auth, 'ADMIN_FX_RATE_CREATED', created.id, { baseCurrency, quoteCurrency, rate, source }, requestIp);
    return this.fxSnapshot(created);
  }

  async expireFxRate(auth: AuthContext, rateId: string, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    requireUuid(rateId, 'rateId');
    const rate = await this.prisma.fxRate.findUnique({ where: { id: rateId } });
    if (!rate) throw new NotFoundException('Taux de change introuvable.');
    const updated = await this.prisma.fxRate.update({
      where: { id: rateId },
      data: { expiresAt: new Date() },
    });
    await this.audit(auth, 'ADMIN_FX_RATE_EXPIRED', rateId, {}, requestIp);
    return this.fxSnapshot(updated);
  }

  // ── Instant item toggle ────────────────────────────────────────────────────

  async listInstantItems(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const countryCode = typeof query.country === 'string' ? query.country.trim().toUpperCase() : undefined;
    const enabled = query.enabled === 'true' ? true : query.enabled === 'false' ? false : undefined;
    const items = await this.prisma.providerCatalogItem.findMany({
      where: {
        ...(countryCode ? { countryCode } : {}),
        ...(enabled !== undefined ? { enabled } : {}),
      },
      orderBy: [{ countryName: 'asc' }, { appName: 'asc' }],
      select: {
        id: true,
        countryCode: true,
        countryName: true,
        appName: true,
        providerPrice: true,
        currency: true,
        enabled: true,
        lastSyncedAt: true,
      },
    });
    return {
      items: items.map((item) => ({
        ...item,
        providerPrice: item.providerPrice.toFixed(4),
        lastSyncedAt: item.lastSyncedAt.toISOString(),
      })),
    };
  }

  // ── Rental number toggle ───────────────────────────────────────────────────

  async listRentalNumbers(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const countryCode = typeof query.country === 'string' ? query.country.trim().toUpperCase() : undefined;
    const availability = typeof query.availability === 'string' ? query.availability.trim().toUpperCase() : undefined;
    const numbers = await this.prisma.providerNumber.findMany({
      where: {
        ...(countryCode ? { countryCode } : {}),
        ...(availability ? { availability: availability as InventoryStatus } : {}),
      },
      orderBy: [{ countryCode: 'asc' }, { availability: 'asc' }],
      select: {
        id: true,
        phoneE164: true,
        countryCode: true,
        providerType: true,
        capabilities: true,
        availability: true,
        monthlyCost: true,
        setupCost: true,
        currency: true,
        registrationRequired: true,
        lastSyncedAt: true,
      },
      take: 200,
    });
    return {
      items: numbers.map((n) => ({
        ...n,
        capabilities: readRentalCapabilities(n.capabilities),
        monthlyCost: n.monthlyCost?.toFixed(4) ?? null,
        setupCost: n.setupCost?.toFixed(4) ?? null,
        lastSyncedAt: n.lastSyncedAt.toISOString(),
      })),
    };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private ruleSnapshot(rule: { id: string; product: string; countryCode: string; provider: string; currency: string; markupPercent: { toFixed: (n: number) => string }; fixedFee: { toFixed: (n: number) => string }; minimumMargin: { toFixed: (n: number) => string } | null; taxPercent: { toFixed: (n: number) => string }; rounding: string; enabled: boolean; createdAt: Date; updatedAt: Date }) {
    return {
      id: rule.id,
      product: rule.product,
      countryCode: rule.countryCode,
      provider: rule.provider,
      currency: rule.currency,
      markupPercent: rule.markupPercent.toFixed(4),
      fixedFee: rule.fixedFee.toFixed(2),
      minimumMargin: rule.minimumMargin?.toFixed(2) ?? null,
      taxPercent: rule.taxPercent.toFixed(4),
      rounding: rule.rounding,
      enabled: rule.enabled,
      createdAt: rule.createdAt.toISOString(),
      updatedAt: rule.updatedAt.toISOString(),
    };
  }

  private fxSnapshot(rate: { id: string; baseCurrency: string; quoteCurrency: string; rate: { toFixed: (n: number) => string }; source: string; effectiveAt: Date; expiresAt: Date | null; createdAt: Date }) {
    return {
      id: rate.id,
      baseCurrency: rate.baseCurrency,
      quoteCurrency: rate.quoteCurrency,
      rate: rate.rate.toFixed(8),
      source: rate.source,
      effectiveAt: rate.effectiveAt.toISOString(),
      expiresAt: rate.expiresAt?.toISOString() ?? null,
      createdAt: rate.createdAt.toISOString(),
    };
  }

  private async audit(
    auth: AuthContext,
    action: string,
    targetId: string,
    metadata: Record<string, unknown>,
    requestIp?: string,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        action,
        targetType: 'PRICE_RULE',
        targetId,
        metadata: metadata as Prisma.InputJsonValue,
        ipAddress: requestIp?.slice(0, 64),
      },
    });
  }
}

function parseDate(value: unknown, field: string): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new BadRequestException(`${field} doit être une chaîne ISO 8601.`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`${field} invalide.`);
  return date;
}

function readRentalCapabilities(value: unknown): { smsInbound: boolean; voiceInbound: boolean; countryName: string | null } {
  const record = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return {
    smsInbound: record.smsInbound === true || record.sms_in === true,
    voiceInbound: record.voiceInbound === true || record.voice_in === true,
    countryName: typeof record.countryName === 'string' && record.countryName.trim()
      ? record.countryName.trim()
      : null,
  };
}
