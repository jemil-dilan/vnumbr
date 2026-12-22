import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

const schema = await readFile(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');

function model(name) {
  const match = schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, 'm'));
  assert.ok(match, `Missing Prisma model ${name}`);
  return match[1];
}

test('schema includes the account, catalog, order, wallet and audit models', () => {
  const requiredModels = [
    'User', 'Role', 'Permission', 'Customer', 'Session', 'VerificationToken', 'AuthRateLimit', 'Provider', 'ProviderAccount',
    'ProviderCatalogItem', 'ProviderNumber', 'PhoneNumber', 'NumberAssignment', 'RentalSubscription',
    'Order', 'OrderItem', 'InstantOrder', 'Wallet', 'WalletLedger',
    'Payment', 'Invoice', 'PaymentWebhook', 'ProviderWebhook', 'PriceRule', 'FxRate',
    'CustomerDocument', 'CountryRule', 'Notification', 'SupportTicket', 'AuditLog',
  ];

  for (const name of requiredModels) assert.ok(model(name));
  assert.equal(schema.includes('model Transaction '), false, 'Transaction must be replaced by Payment');
});

test('authentication records store token hashes and bounded expiry metadata', () => {
  assert.match(model('Session'), /tokenHash\s+String\s+@unique/);
  assert.match(model('Session'), /expiresAt\s+DateTime/);
  assert.match(model('Session'), /revokedAt\s+DateTime\?/);
  assert.match(model('VerificationToken'), /tokenHash\s+String\s+@unique/);
  assert.match(model('VerificationToken'), /consumedAt\s+DateTime\?/);
  assert.match(model('VerificationToken'), /purpose\s+VerificationPurpose/);
  assert.match(model('AuthRateLimit'), /key\s+String\s+@id/);
  assert.match(model('AuthRateLimit'), /windowExpiresAt\s+DateTime/);
  assert.match(model('User'), /mfaSecretEncrypted\s+String\?/);
  assert.match(model('User'), /mfaRecoveryCodeHashes\s+String\[\]/);
  assert.match(model('Session'), /adminMfaVerifiedAt\s+DateTime\?/);
});

test('commercial number records can represent mobile numbers only', () => {
  const match = schema.match(/enum NumberType\s*\{([^}]*)\}/);
  assert.ok(match, 'NumberType enum is missing');
  assert.deepEqual(match[1].trim().split(/\s+/), ['MOBILE']);
});

test('country catalog release requires separate commercial, regulatory, and provider approvals', () => {
  assert.match(model('CountryRule'), /enabled\s+Boolean\s+@default\(false\)/);
  assert.match(model('CountryRule'), /commercialApprovalReference\s+String\?/);
  assert.match(model('CountryRule'), /commercialApprovedAt\s+DateTime\?/);
  assert.match(model('CountryRule'), /regulatoryApprovedAt\s+DateTime\?/);
  assert.match(model('CountryRule'), /providerCapabilitiesVerifiedAt\s+DateTime\?/);
});

test('number and rental enums contain the requested lifecycle states', () => {
  const numberStates = new Set(schema.match(/enum NumberStatus\s*\{([^}]*)\}/)[1].trim().split(/\s+/));
  for (const state of [
    'AVAILABLE', 'RESERVED', 'PENDING_PAYMENT', 'PENDING_DOCUMENTATION',
    'ACTIVE', 'PAUSED', 'SUSPENDED', 'EXPIRED', 'CANCELLED', 'RELEASED',
  ]) assert.ok(numberStates.has(state), `Missing number status ${state}`);

  const rentalStates = new Set(schema.match(/enum RentalStatus\s*\{([^}]*)\}/)[1].trim().split(/\s+/));
  for (const state of ['PENDING_PAYMENT', 'ACTIVE', 'PAYMENT_DUE', 'CANCELLED', 'RELEASED']) {
    assert.ok(rentalStates.has(state), `Missing rental status ${state}`);
  }
});

test('money is stored as decimal amounts with an ISO currency', () => {
  for (const name of ['Order', 'Payment', 'Wallet', 'WalletLedger', 'PriceRule', 'FxRate']) {
    assert.match(model(name), /Decimal/, `${name} must use Decimal money columns`);
  }
  for (const name of ['Order', 'Payment', 'Wallet', 'OrderItem']) {
    assert.match(model(name), /currency\s+String\s+(@default\([^)]*\)\s+)?@db\.VarChar\(3\)/, `${name} must store a 3-letter currency`);
  }
});

test('wallet, order and ledger identifiers are idempotent per scope', () => {
  assert.match(model('Wallet'), /@@unique\(\[customerId\]\)/);
  assert.match(model('Wallet'), /currency\s+String\s+@default\("EUR"\)/);
  assert.match(model('WalletLedger'), /idempotencyKey\s+String\s+@unique/);
  assert.match(model('WalletLedger'), /originalCurrency\s+String\?/);
  assert.match(model('WalletLedger'), /originalAmount\s+Decimal\?/);
  assert.match(model('WalletLedger'), /fxRate\s+Decimal\?/);
  assert.match(model('Order'), /idempotencyKey\s+String\s+@unique/);
  assert.match(model('Payment'), /idempotencyKey\s+String\s+@unique/);
  assert.match(model('Order'), /orderNumber\s+String\s+@unique/);
});

test('orders cover both products and snapshots item pricing', () => {
  assert.match(model('Order'), /kind\s+OrderKind/);
  assert.match(model('Order'), /status\s+OrderStatus/);
  assert.match(model('OrderItem'), /unitAmount\s+Decimal/);
  assert.match(model('OrderItem'), /totalAmount\s+Decimal/);
  assert.match(model('OrderItem'), /providerCost\s+Decimal\?/);
  assert.match(model('InstantOrder'), /codeCiphertext\s+String\?/);
  assert.match(model('InstantOrder'), /timeoutAt\s+DateTime/);
});

test('tenant-owned commercial records keep customer ownership in the schema', () => {
  for (const name of [
    'Membership', 'NumberAssignment', 'RentalSubscription', 'Order', 'InstantOrder',
    'Wallet', 'Payment', 'Invoice', 'CustomerDocument', 'Notification', 'SupportTicket', 'AuditLog',
  ]) assert.match(model(name), /customerId\s+String\??\s+@db\.Uuid/);
});

test('child records use composite foreign keys to prevent cross-customer links', () => {
  assert.match(model('RentalSubscription'), /@relation\(fields: \[assignmentId, customerId\], references: \[id, customerId\]/);
  assert.match(model('Payment'), /@relation\(fields: \[rentalId, customerId\], references: \[id, customerId\]/);
  assert.match(model('Order'), /@@unique\(\[id, customerId\]\)/);
});

test('a partial unique index blocks two active assignments for one number', async () => {
  const migrations = await readdir(new URL('../prisma/migrations', import.meta.url));
  const files = await Promise.all(migrations.map(async (name) => {
    try {
      return await readFile(new URL(`../prisma/migrations/${name}/migration.sql`, import.meta.url), 'utf8');
    } catch {
      return '';
    }
  }));
  const sql = files.join('\n');
  assert.match(sql, /CREATE UNIQUE INDEX "number_assignment_active_unique"/);
  assert.match(sql, /WHERE "status" IN \([^)]*'ACTIVE'[^)]*\)/);
});
