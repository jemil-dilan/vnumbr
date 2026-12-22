/**
 * M2-05 — payment webhook idempotency and replay-safety tests.
 *
 * Uses a real PostgreSQL test database (same as other integration tests) with
 * the MockPaymentAdapter so no provider credential is required.
 *
 * Invariants under test:
 * 1. A webhook event is stored immediately with RECEIVED status.
 * 2. Replaying the same (provider, eventId) is a no-op — wallet credited once.
 * 3. A webhook with an invalid signature is stored as FAILED and never credits.
 * 4. A wrong amount or currency mismatch is rejected and the payment marked FAILED.
 * 5. An unknown reference is stored as PROCESSED without touching any wallet.
 * 6. A FAILED webhook with a due nextRetryAt is re-processed by retryFailed().
 * 7. An unknown provider name is rejected before any DB write.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import '../src/config/env.js';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { createOpaqueToken, hashToken } from '../src/auth/auth.crypto.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PaymentWebhooksService } from '../src/payments/payment-webhooks.service.js';
import { WalletService } from '../src/wallet/wallet.service.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function buildApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule, { rawBody: true, logger: false });
  app.setGlobalPrefix('api/v1');
  await app.init();
  return app;
}

interface WorkspaceSeed {
  userId: string;
  customerId: string;
}

async function seedWorkspace(prisma: PrismaService): Promise<WorkspaceSeed> {
  const suffix = randomUUID().slice(0, 8);
  const customer = await prisma.customer.create({
    data: { name: `Webhook Test ${suffix}`, billingEmail: `webhook-${suffix}@example.test` },
  });
  const user = await prisma.user.create({
    data: {
      email: `webhook-${suffix}@example.test`,
      name: 'Webhook Test User',
      passwordHash: 'x',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    },
  });
  const role = await prisma.role.upsert({
    where: { name: 'CUSTOMER' },
    update: {},
    create: { name: 'CUSTOMER' },
  });
  await prisma.membership.create({ data: { userId: user.id, customerId: customer.id, roleId: role.id } });
  const token = createOpaqueToken();
  await prisma.session.create({
    data: {
      userId: user.id,
      activeCustomerId: customer.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return { userId: user.id, customerId: customer.id };
}

async function cleanupWorkspace(prisma: PrismaService, customerId: string, userId: string): Promise<void> {
  await prisma.auditLog.deleteMany({ where: { customerId } });
  await prisma.paymentWebhook.deleteMany({ where: { provider: 'mock-payment' } });
  const wallets = await prisma.wallet.findMany({ where: { customerId }, select: { id: true } });
  if (wallets.length) {
    await prisma.walletLedger.deleteMany({ where: { walletId: { in: wallets.map((w) => w.id) } } });
    await prisma.wallet.deleteMany({ where: { id: { in: wallets.map((w) => w.id) } } });
  }
  // Invoices reference payments (M6-03), so they go first.
  await prisma.invoice.deleteMany({ where: { customerId } });
  await prisma.payment.deleteMany({ where: { customerId } });
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.membership.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.customer.deleteMany({ where: { id: customerId } });
}

function mockAuth(userId: string, customerId: string): AuthContext {
  return {
    userId,
    sessionId: randomUUID(),
    customerId,
    roles: ['CUSTOMER'],
    globalRoles: [],
    transport: 'cookie',
  };
}

function successPayload(reference: string): { id: string; type: string; data: { reference: string } } {
  return { id: `evt_${randomUUID()}`, type: 'payment.succeeded', data: { reference } };
}

// ---------------------------------------------------------------------------
// Tests — each test creates its own app instance and cleans up after itself.
// ---------------------------------------------------------------------------

test('webhook credits wallet exactly once and replays are no-ops', async () => {
  const app = await buildApp();
  const prisma = app.get(PrismaService);
  const payments = app.get(PaymentsService);
  const webhooks = app.get(PaymentWebhooksService);
  const wallet = app.get(WalletService);

  const { userId, customerId } = await seedWorkspace(prisma);
  const auth = mockAuth(userId, customerId);

  try {
    const { payment } = await payments.createTopUp(auth, {
      provider: 'mock-payment',
      currency: 'EUR',
      amount: '20.00',
    });
    const providerRef = payment.reference!;

    const eventPayload = successPayload(providerRef);
    const rawBody = Buffer.from(JSON.stringify(eventPayload));

    // First receive — should PROCESS and credit wallet.
    const r1 = await webhooks.receive('mock-payment', eventPayload, {}, rawBody);
    assert.equal(r1.status, 'PROCESSED');
    const { wallet: w1 } = await wallet.getWallet(customerId);
    assert.equal(w1.available, '20.00');

    // D-013: a webhook-first top-up issues the paid invoice and notifies once.
    const invoice = await prisma.invoice.findFirst({ where: { paymentId: payment.id } });
    assert.ok(invoice, 'invoice must be issued on the webhook path');
    assert.equal(invoice!.status, 'PAID');
    assert.equal(invoice!.total.toFixed(2), '20.00');
    const notifications = await prisma.notification.findMany({
      where: { customerId, kind: 'WALLET_TOP_UP' },
    });
    assert.equal(notifications.length, 1);
    assert.match(notifications[0]!.body, new RegExp(invoice!.invoiceNumber));

    // The top-up confirmation email is queued and sent best-effort.
    let topUpEmail: { template: string; status: string } | null = null;
    for (let attempt = 0; attempt < 80; attempt += 1) {
      topUpEmail = await prisma.emailOutbox.findFirst({
        where: { customerId, template: 'top-up' },
        select: { template: true, status: true },
      });
      if (topUpEmail && topUpEmail.status !== 'SENDING' && topUpEmail.status !== 'PENDING') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(topUpEmail, 'top-up confirmation email must be queued');
    assert.equal(topUpEmail!.status, 'SENT');

    // Exact replay of the same eventId — SKIPPED, balance unchanged.
    const r2 = await webhooks.receive('mock-payment', eventPayload, {}, rawBody);
    assert.equal(r2.status, 'SKIPPED');
    const { wallet: w2 } = await wallet.getWallet(customerId);
    assert.equal(w2.available, '20.00');
    assert.equal(await prisma.invoice.count({ where: { paymentId: payment.id } }), 1);
    assert.equal(await prisma.notification.count({ where: { customerId, kind: 'WALLET_TOP_UP' } }), 1);

    // Different eventId, same reference — payment already SUCCEEDED so SKIPPED.
    const dup = successPayload(providerRef);
    const r3 = await webhooks.receive('mock-payment', dup, {}, Buffer.from(JSON.stringify(dup)));
    assert.equal(r3.status, 'SKIPPED');
    const { wallet: w3 } = await wallet.getWallet(customerId);
    assert.equal(w3.available, '20.00');
  } finally {
    await cleanupWorkspace(prisma, customerId, userId);
    await app.close();
  }
});

test('webhook with invalid signature is stored FAILED and never credits', async () => {
  const app = await buildApp();
  const prisma = app.get(PrismaService);
  const payments = app.get(PaymentsService);
  const webhooks = app.get(PaymentWebhooksService);
  const wallet = app.get(WalletService);

  const { userId, customerId } = await seedWorkspace(prisma);
  const auth = mockAuth(userId, customerId);

  try {
    const { payment } = await payments.createTopUp(auth, {
      provider: 'mock-payment',
      currency: 'EUR',
      amount: '10.00',
    });
    const eventPayload = successPayload(payment.reference!);
    const rawBody = Buffer.from(JSON.stringify(eventPayload));

    // MockPaymentAdapter rejects when x-mock-signature === 'invalid'.
    const r = await webhooks.receive('mock-payment', eventPayload, { 'x-mock-signature': 'invalid' }, rawBody);
    assert.equal(r.status, 'STORED_FAILED');

    const { wallet: w } = await wallet.getWallet(customerId);
    assert.equal(w.available, '0.00');

    const hook = await prisma.paymentWebhook.findUnique({ where: { id: r.webhookId } });
    assert.equal(hook?.status, 'FAILED');
    assert.equal(hook?.signatureValid, false);
  } finally {
    await cleanupWorkspace(prisma, customerId, userId);
    await app.close();
  }
});

test('webhook with unknown reference is stored PROCESSED without crediting', async () => {
  const app = await buildApp();
  const prisma = app.get(PrismaService);
  const webhooks = app.get(PaymentWebhooksService);
  const { userId, customerId } = await seedWorkspace(app.get(PrismaService));

  try {
    // A reference that does not match any local Payment record.
    const unknownRef = `mockpay-success-00000000-9999`;
    const eventPayload = { id: `evt_unknown_${randomUUID()}`, type: 'payment.succeeded', data: { reference: unknownRef } };
    const rawBody = Buffer.from(JSON.stringify(eventPayload));

    const r = await webhooks.receive('mock-payment', eventPayload, {}, rawBody);
    assert.equal(r.status, 'STORED_PENDING');

    const hook = await prisma.paymentWebhook.findUnique({ where: { id: r.webhookId } });
    assert.equal(hook?.status, 'PROCESSED');
  } finally {
    await cleanupWorkspace(prisma, customerId, userId);
    await app.close();
  }
});

test('webhook rejects amount or currency mismatch and marks payment FAILED', async () => {
  const app = await buildApp();
  const prisma = app.get(PrismaService);
  const payments = app.get(PaymentsService);
  const webhooks = app.get(PaymentWebhooksService);
  const wallet = app.get(WalletService);

  const { userId, customerId } = await seedWorkspace(prisma);
  const auth = mockAuth(userId, customerId);

  try {
    const { payment } = await payments.createTopUp(auth, {
      provider: 'mock-payment',
      currency: 'EUR',
      amount: '15.00',
    });

    // Tamper the stored amount so it no longer matches what the mock adapter returns (15.00).
    await prisma.payment.update({ where: { id: payment.id }, data: { amount: '5.00' } });

    const eventPayload = successPayload(payment.reference!);
    const rawBody = Buffer.from(JSON.stringify(eventPayload));
    const r = await webhooks.receive('mock-payment', eventPayload, {}, rawBody);

    assert.equal(r.status, 'STORED_FAILED');

    const { wallet: w } = await wallet.getWallet(customerId);
    assert.equal(w.available, '0.00');

    const updated = await prisma.payment.findUnique({ where: { id: payment.id } });
    assert.equal(updated?.status, 'FAILED');
    assert.equal(updated?.failureCode, 'AMOUNT_OR_CURRENCY_MISMATCH');
  } finally {
    await cleanupWorkspace(prisma, customerId, userId);
    await app.close();
  }
});

test('failed webhook is retried and credited by retryFailed()', async () => {
  const app = await buildApp();
  const prisma = app.get(PrismaService);
  const payments = app.get(PaymentsService);
  const webhooks = app.get(PaymentWebhooksService);
  const wallet = app.get(WalletService);

  const { userId, customerId } = await seedWorkspace(prisma);
  const auth = mockAuth(userId, customerId);

  try {
    const { payment } = await payments.createTopUp(auth, {
      provider: 'mock-payment',
      currency: 'EUR',
      amount: '8.00',
    });
    const eventPayload = successPayload(payment.reference!);

    // Insert a FAILED webhook record as if a previous attempt failed transiently.
    type WebhookCreateInput = Parameters<(typeof prisma.paymentWebhook)['create']>[0]['data'];
    const hook = await prisma.paymentWebhook.create({
      data: {
        id: randomUUID(),
        provider: 'mock-payment',
        eventId: `evt_retry_${randomUUID()}`,
        payload: eventPayload as unknown as WebhookCreateInput['payload'],
        signatureValid: true,
        status: 'FAILED',
        attempts: 1,
        nextRetryAt: new Date(Date.now() - 1000),
        error: 'simulated transient error',
      },
    });

    const count = await webhooks.retryFailed();
    assert.ok(count >= 1, `expected at least 1 retry, got ${count}`);

    const updated = await prisma.paymentWebhook.findUnique({ where: { id: hook.id } });
    assert.equal(updated?.status, 'PROCESSED');

    const { wallet: w } = await wallet.getWallet(customerId);
    assert.equal(w.available, '8.00');
  } finally {
    await cleanupWorkspace(prisma, customerId, userId);
    await app.close();
  }
});

test('unknown provider name is rejected before any DB write', async () => {
  const app = await buildApp();
  const webhooks = app.get(PaymentWebhooksService);

  try {
    await assert.rejects(
      () => webhooks.receive('unknown-provider', {}, {}, Buffer.from('{}')),
      (error: unknown) => error instanceof Error && error.message.includes('inconnu'),
    );
  } finally {
    await app.close();
  }
});
