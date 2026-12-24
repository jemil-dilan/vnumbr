import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import dotenv from 'dotenv';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { hashPassword } from '../src/auth/auth.crypto.js';
import {
  DEFAULT_SEED_COUNTRIES,
  DEFAULT_SEED_PRODUCTS,
  defaultPriceRuleCreateInputs,
} from '../src/pricing/default-price-rules.js';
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
const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? randomBytes(18).toString('base64url');

async function seed() {
  const role = await prisma.role.upsert({
    where: { name: 'SUPER_ADMIN' },
    update: {},
    create: { name: 'SUPER_ADMIN' },
  });

  let admin = await prisma.user.findUnique({ where: { email: adminEmail } });
  let adminCreated = false;
  const passwordHash = await hashPassword(adminPassword);
  if (admin) {
    admin = await prisma.user.update({
      where: { id: admin.id },
      data: {
        status: 'ACTIVE',
        emailVerifiedAt: admin.emailVerifiedAt ?? new Date(),
        passwordHash,
      },
    });
  } else {
    admin = await prisma.user.create({
      data: {
        email: adminEmail,
        name: 'VNumber administrator',
        passwordHash,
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
  for (const product of DEFAULT_SEED_PRODUCTS) {
    for (const countryCode of DEFAULT_SEED_COUNTRIES) {
      for (const rule of defaultPriceRuleCreateInputs(product.product, product.provider, countryCode)) {
        await prisma.priceRule.upsert({
          where: {
            product_countryCode_provider_currency: {
              product: rule.product,
              countryCode: rule.countryCode,
              provider: rule.provider,
              currency: rule.currency,
            },
          },
          update: {},
          create: rule,
        });
      }
    }
  }

  console.log(`Seed complete. Administrator: ${adminEmail}`);
  console.log(`Administrator password has been ${adminCreated ? 'set' : 'updated'} to: ${adminPassword}`);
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
