import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { AuthContext } from '../auth/auth.types.js';
import { requireTenant } from '../common/tenant.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Billing profile (M6-06, D-013). The customer's own billing identity, snapshotted
 * verbatim on every invoice at issuance. `countryCode` is the billing country.
 * Required fields and postal-code shapes vary per country; countries in the
 * XAF zone commonly have no postal codes, so it is optional there.
 */

const NAME_MIN = 2;
const NAME_MAX = 120;
const ADDRESS_MIN = 5;
const ADDRESS_MAX = 500;
const CITY_MIN = 2;
const CITY_MAX = 100;
const POSTAL_MAX = 16;
const PHONE_MAX = 20;

const POSTAL_PATTERNS: Record<string, RegExp> = {
  FR: /^\d{5}$/,
  DE: /^\d{5}$/,
  AT: /^\d{4}$/,
  CH: /^\d{4}$/,
  BE: /^\d{4}$/,
  NL: /^\d{4}\s?[A-Z]{2}$/i,
  LU: /^\d{4}$/,
  ES: /^\d{5}$/,
  IT: /^\d{5}$/,
  PT: /^\d{4}-\d{3}$/,
  PL: /^\d{2}-\d{3}$/,
  GB: /^[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}$/i,
  US: /^\d{5}(-\d{4})?$/,
  CA: /^[A-Z]\d[A-Z]\s?\d[A-Z]\d$/i,
};

/** Countries where postal codes are not commonly used; postal code is optional. */
const POSTAL_OPTIONAL = new Set([
  'CM', 'CI', 'SN', 'CD', 'CG', 'GA', 'GQ', 'CF', 'TD', 'ML', 'BF', 'NE', 'BJ', 'TG',
]);

const VAT_PATTERN = /^[A-Z]{2}[0-9A-Z]{2,13}$/;
const PHONE_PATTERN = /^\+?[0-9 .()-]{6,20}$/;

const BILLING_SELECT = {
  name: true,
  billingEmail: true,
  billingName: true,
  billingAddress: true,
  billingCity: true,
  billingPostalCode: true,
  billingVatId: true,
  billingPhone: true,
  countryCode: true,
} satisfies Prisma.CustomerSelect;

export type BillingProfile = Prisma.CustomerGetPayload<{ select: typeof BILLING_SELECT }>;

@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService) {}

  async get(auth: AuthContext): Promise<BillingProfile> {
    const tenant = requireTenant(auth);
    const customer = await this.prisma.customer.findFirst({
      where: { id: tenant.customerId, status: 'ACTIVE' },
      select: BILLING_SELECT,
    });
    if (!customer) throw new ForbiddenException('Cet espace client n’est pas actif.');
    return customer;
  }

  async update(auth: AuthContext, input: unknown, ipAddress: string | undefined): Promise<BillingProfile> {
    const tenant = requireTenant(auth);
    const body = asRecord(input);
    const countryCode = requiredText(body.countryCode, 'Le pays', 2, 2).toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) throw new BadRequestException('Le pays est invalide (code ISO à 2 lettres attendu).');

    const data = {
      billingName: requiredText(body.billingName, 'Le nom de facturation', NAME_MIN, NAME_MAX),
      billingAddress: requiredText(body.billingAddress, 'L’adresse', ADDRESS_MIN, ADDRESS_MAX),
      billingCity: requiredText(body.billingCity, 'La ville', CITY_MIN, CITY_MAX),
      billingPostalCode: optionalText(body.billingPostalCode, 'Le code postal', 2, POSTAL_MAX),
      billingVatId: optionalText(body.billingVatId, 'Le numéro de TVA', 4, 15),
      billingPhone: optionalText(body.billingPhone, 'Le téléphone', 6, PHONE_MAX),
      countryCode,
    };

    if (!POSTAL_OPTIONAL.has(countryCode) && !data.billingPostalCode) {
      throw new BadRequestException('Le code postal est requis.');
    }
    const pattern = POSTAL_PATTERNS[countryCode];
    if (pattern && data.billingPostalCode && !pattern.test(data.billingPostalCode)) {
      throw new BadRequestException('Le code postal est invalide pour ce pays.');
    }
    if (data.billingVatId && !VAT_PATTERN.test(data.billingVatId)) {
      throw new BadRequestException('Le numéro de TVA est invalide (format attendu : DE123456789).');
    }
    if (data.billingPhone && !PHONE_PATTERN.test(data.billingPhone)) {
      throw new BadRequestException('Le téléphone est invalide.');
    }

    const customer = await this.prisma.customer.findFirst({
      where: { id: tenant.customerId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!customer) throw new ForbiddenException('Cet espace client n’est pas actif.');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.customer.update({
        where: { id: tenant.customerId },
        data,
        select: BILLING_SELECT,
      });
      await tx.auditLog.create({
        data: {
          customerId: tenant.customerId,
          actorId: auth.userId,
          action: 'BILLING_PROFILE_UPDATED',
          targetType: 'CUSTOMER',
          targetId: tenant.customerId,
          metadata: { countryCode, hasVatId: Boolean(data.billingVatId) } as Prisma.InputJsonObject,
          ipAddress: ipAddress ?? null,
        },
      });
      return updated;
    });
  }
}

function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
}

function requiredText(value: unknown, label: string, min: number, max: number): string {
  const trimmed = text(value);
  if (trimmed.length < min) throw new BadRequestException(`${label} est requis (${min} caractères minimum).`);
  if (trimmed.length > max) throw new BadRequestException(`${label} est trop long (${max} caractères maximum).`);
  return trimmed;
}

function optionalText(value: unknown, label: string, min: number, max: number): string | null {
  const trimmed = text(value);
  if (!trimmed) return null;
  if (trimmed.length < min) throw new BadRequestException(`${label} est trop court (${min} caractères minimum).`);
  if (trimmed.length > max) throw new BadRequestException(`${label} est trop long (${max} caractères maximum).`);
  return trimmed;
}
