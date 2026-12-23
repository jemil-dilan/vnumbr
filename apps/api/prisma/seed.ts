import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { hashPassword } from '../src/auth/auth.crypto.js';
import { prismaPgAdapter } from '../src/prisma/connection.js';

dotenv.config({ path: resolve(process.cwd(), '../../.env') });

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_SEED_IN_PRODUCTION !== 'true') {
  throw new Error('Refusing to run the development seed in production. Set ALLOW_SEED_IN_PRODUCTION=true to override.');
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required to seed the database.');
}

const prisma = new PrismaClient({ adapter: prismaPgAdapter(connectionString) });

const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? 'admin@vnumber.local').trim().toLowerCase();
const generatedPassword = !process.env.SEED_ADMIN_PASSWORD;
const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? randomBytes(18).toString('base64url');

async function seed() {
  const role = await prisma.role.upsert({
    where: { name: 'SUPER_ADMIN' },
    update: {},
    create: { name: 'SUPER_ADMIN' },
  });

  let admin = await prisma.user.findUnique({ where: { email: adminEmail } });
  let adminCreated = false;
  if (admin) {
    admin = await prisma.user.update({
      where: { id: admin.id },
      data: { status: 'ACTIVE', emailVerifiedAt: admin.emailVerifiedAt ?? new Date() },
    });
  } else {
    admin = await prisma.user.create({
      data: {
        email: adminEmail,
        name: 'VNumber administrator',
        passwordHash: await hashPassword(adminPassword),
        status: 'ACTIVE',
        emailVerifiedAt: new Date(),
      },
    });
    adminCreated = true;
  }

  await prisma.globalRoleAssignment.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: role.id } },
    update: {},
    create: { userId: admin.id, roleId: role.id },
  });

  for (const provider of [
    { name: 'PVACODES', secretRef: 'mock:PVACODES_API_KEY' },
    { name: 'DIDWW', secretRef: 'mock:DIDWW_API_KEY' },
  ]) {
    const saved = await prisma.provider.upsert({
      where: { name: provider.name },
      update: {},
      create: { name: provider.name, enabled: false },
    });
    await prisma.providerAccount.upsert({
      where: {
        providerId_environment_externalAccountId: {
          providerId: saved.id,
          environment: 'mock',
          externalAccountId: 'mock',
        },
      },
      update: { secretRef: provider.secretRef, enabled: false },
      create: {
        providerId: saved.id,
        environment: 'mock',
        externalAccountId: 'mock',
        secretRef: provider.secretRef,
        enabled: false,
      },
    });
  }

  // Sample manual FX rates. Replace them from the admin before any real sale.
  const effectiveAt = new Date('2026-01-01T00:00:00.000Z');
  for (const rate of [
    { baseCurrency: 'USD', quoteCurrency: 'EUR', rate: '0.92000000' },
    { baseCurrency: 'EUR', quoteCurrency: 'USD', rate: '1.08000000' },
    { baseCurrency: 'USD', quoteCurrency: 'XAF', rate: '600.00000000' },
    { baseCurrency: 'EUR', quoteCurrency: 'XAF', rate: '655.95700000' },
    { baseCurrency: 'XAF', quoteCurrency: 'EUR', rate: '0.00152449' },
    { baseCurrency: 'XAF', quoteCurrency: 'USD', rate: '0.00166667' },
  ]) {
    await prisma.fxRate.upsert({
      where: {
        baseCurrency_quoteCurrency_effectiveAt: {
          baseCurrency: rate.baseCurrency,
          quoteCurrency: rate.quoteCurrency,
          effectiveAt,
        },
      },
      update: { rate: rate.rate, source: 'SEED' },
      create: { ...rate, source: 'SEED', effectiveAt },
    });
  }

  // Sample price rules so the mock catalogue is browsable after a sync. They
  // are placeholders: replace markup, fees and tax from the admin before any
  // real sale. Each product/country/currency pair needs its own rule.
  const ruleCurrencies = [
    { currency: 'EUR', markupPercent: '25.00', fixedFee: '0.10', taxPercent: '20.00', rounding: 'NONE' },
    { currency: 'USD', markupPercent: '25.00', fixedFee: '0.10', taxPercent: '0.00', rounding: 'NONE' },
    { currency: 'XAF', markupPercent: '25.00', fixedFee: '100.00', taxPercent: '19.25', rounding: 'UP' },
  ];
  for (const product of [
    { product: 'INSTANT' as const, provider: 'PVACODES' },
    { product: 'RENTAL' as const, provider: 'DIDWW' },
  ]) {
    for (const countryCode of ['FR', 'BE', 'DE', 'US', 'GB', 'CI']) {
      for (const rule of ruleCurrencies) {
        await prisma.priceRule.upsert({
          where: {
            product_countryCode_provider_currency: {
              product: product.product,
              countryCode,
              provider: product.provider,
              currency: rule.currency,
            },
          },
          update: {},
          create: {
            product: product.product,
            countryCode,
            provider: product.provider,
            currency: rule.currency,
            markupPercent: rule.markupPercent,
            fixedFee: rule.fixedFee,
            minimumMargin: null,
            rounding: rule.rounding,
            taxPercent: rule.taxPercent,
            enabled: true,
          },
        });
      }
    }
  }

  console.log(`Seed complete. Administrator: ${adminEmail}`);
  if (generatedPassword && adminCreated) {
    console.log(`Local administrator password (shown once): ${adminPassword}`);
  }
  if (!adminCreated) {
    console.log('The administrator already existed; its password was left unchanged.');
  }
  console.log('Provider accounts are mock and disabled. Sample FX rates are placeholders.');
}

seed()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
