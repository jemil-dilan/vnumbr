import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { EmailOutboxService, EMAIL_MAX_ATTEMPTS } from '../src/email/email-outbox.service.js';
import { renderEmail } from '../src/email/email.templates.js';
import type { EmailMessage, EmailPort, SentEmail } from '../src/integrations/ports/email.port.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const prisma = new PrismaService();
after(async () => { await prisma.$disconnect(); });

function auth(customerId: string): AuthContext {
  return { userId: randomUUID(), sessionId: randomUUID(), customerId, roles: [], globalRoles: [], transport: 'cookie' };
}

/** In-memory port whose behaviour can be flipped per call. */
class ScriptedEmailPort implements EmailPort {
  readonly name = 'scripted';
  readonly messages: Array<EmailMessage & { messageId: string; sentAt: Date }> = [];
  failNext = 0;
  configured = true;

  isConfigured(): boolean {
    return this.configured;
  }

  async send(message: EmailMessage): Promise<SentEmail> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error('PROVIDER_UNAVAILABLE token=secret-bearer-123');
    }
    const messageId = `scripted-${this.messages.length + 1}`;
    const sentAt = new Date();
    this.messages.push({ ...message, messageId, sentAt });
    return { provider: this.name, messageId, accepted: [String(message.to)], sentAt };
  }
}

async function createCustomer(label: string, billingEmail?: string) {
  return prisma.customer.create({ data: { name: `${label} ${randomUUID()}`, billingEmail } });
}

async function cleanup(customerIds: string[]) {
  if (!customerIds.length) return;
  await prisma.emailOutbox.deleteMany({ where: { customerId: { in: customerIds } } });
  await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
}

test('notify writes the in-app event and queues the matching email for the billing address', async () => {
  const customerIds: string[] = [];
  try {
    const customer = await createCustomer('notify', 'billing@example.test');
    customerIds.push(customer.id);
    const port = new ScriptedEmailPort();
    const outbox = new EmailOutboxService(prisma, port);
    const notifications = new NotificationsService(prisma, outbox);

    await notifications.notify({
      customerId: customer.id,
      kind: 'WALLET_TOP_UP',
      title: 'Portefeuille rechargé',
      body: 'Votre recharge de 10,00 EUR est disponible.',
      email: {
        template: 'top-up',
        data: { amount: '10,00', currency: 'EUR', invoiceNumber: 'VN-2026-000001' },
      },
    });

    const rows = await prisma.notification.findMany({ where: { customerId: customer.id } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.kind, 'WALLET_TOP_UP');

    const queued = await prisma.emailOutbox.findMany({ where: { customerId: customer.id } });
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.recipient, 'billing@example.test');
    assert.equal(queued[0]!.template, 'top-up');
    assert.equal(queued[0]!.status, 'PENDING');
    assert.match(queued[0]!.text, /10,00 EUR/);
    assert.match(queued[0]!.html, /VN-2026-000001/);
  } finally {
    await cleanup(customerIds);
  }
});

test('notifications stay tenant-scoped and a foreign id is a 404', async () => {
  const customerIds: string[] = [];
  try {
    const own = await createCustomer('own');
    const foreign = await createCustomer('foreign');
    customerIds.push(own.id, foreign.id);
    const outbox = new EmailOutboxService(prisma, new ScriptedEmailPort());
    const notifications = new NotificationsService(prisma, outbox);

    const mine = await prisma.notification.create({
      data: { customerId: own.id, kind: 'ORDER_PAID', title: 'A', body: 'own event' },
    });
    await prisma.notification.create({
      data: { customerId: foreign.id, kind: 'ORDER_PAID', title: 'B', body: 'foreign event' },
    });

    const page = await notifications.list(auth(own.id));
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0]!.body, 'own event');
    assert.equal(page.unreadCount, 1);

    const counts = await notifications.unreadCount(auth(own.id));
    assert.deepEqual(counts, { unreadCount: 1 });

    const foreignNotification = await prisma.notification.findFirstOrThrow({ where: { customerId: foreign.id } });
    await assert.rejects(() => notifications.markRead(auth(own.id), foreignNotification.id), /Notification introuvable/);
    await assert.rejects(() => notifications.list(auth(own.id), { cursor: 'not-a-date' }), /Curseur/);

    const marked = await notifications.markAllRead(auth(own.id));
    assert.deepEqual(marked, { updated: 1 });
    assert.deepEqual(await notifications.unreadCount(auth(own.id)), { unreadCount: 0 });

    const stillUnread = await prisma.notification.findFirstOrThrow({ where: { customerId: foreign.id } });
    assert.equal(stillUnread.readAt, null);
    assert.ok(mine.id);
  } finally {
    await cleanup(customerIds);
  }
});

test('the list pages many notifications without duplicates or gaps', async () => {
  const customerIds: string[] = [];
  try {
    const customer = await createCustomer('paging');
    customerIds.push(customer.id);
    const outbox = new EmailOutboxService(prisma, new ScriptedEmailPort());
    const notifications = new NotificationsService(prisma, outbox);

    const base = new Date('2026-12-01T00:00:00.000Z').getTime();
    await prisma.notification.createMany({
      data: Array.from({ length: 35 }, (_, index) => ({
        customerId: customer.id,
        kind: 'ORDER_PAID',
        title: `Event ${index}`,
        body: `body ${index}`,
        // Deliberately duplicated timestamps: the id tiebreaker must keep paging stable.
        createdAt: new Date(base + Math.floor(index / 5) * 1_000),
      })),
    });

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await notifications.list(auth(customer.id), { limit: 10, cursor: cursor ?? undefined });
      seen.push(...page.items.map((item) => item.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    assert.equal(seen.length, 35);
    assert.equal(new Set(seen).size, 35);
  } finally {
    await cleanup(customerIds);
  }
});

test('the outbox sends once, retries with backoff, then parks an exhausted row as FAILED', async () => {
  const customerIds: string[] = [];
  try {
    const customer = await createCustomer('outbox');
    customerIds.push(customer.id);
    const port = new ScriptedEmailPort();
    const outbox = new EmailOutboxService(prisma, port);

    const first = await outbox.enqueue(prisma, {
      customerId: customer.id,
      recipient: 'customer@example.test',
      template: 'order-paid',
      data: { orderNumber: 'VN-ORDER-1', amount: '12,00', currency: 'EUR' },
    });
    assert.ok(first);

    port.failNext = 1;
    const retried = await outbox.deliverById(first.id);
    assert.equal(retried, 'retrying');
    const afterFailure = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(afterFailure.status, 'PENDING');
    assert.equal(afterFailure.attempts, 1);
    assert.ok(afterFailure.nextAttemptAt.getTime() > Date.now());
    // The provider error is stored without leaking secrets.
    assert.match(afterFailure.lastError ?? '', /PROVIDER_UNAVAILABLE/);
    assert.doesNotMatch(afterFailure.lastError ?? '', /secret-bearer-123/);

    // A retry before the backoff deadline is claimed by nobody.
    const early = await outbox.deliverById(first.id);
    assert.equal(early, 'skipped');

    // Force the row due and deliver it.
    await prisma.emailOutbox.update({ where: { id: first.id }, data: { nextAttemptAt: new Date(0) } });
    const sent = await outbox.deliverById(first.id);
    assert.equal(sent, 'sent');
    const delivered = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(delivered.status, 'SENT');
    assert.equal(delivered.providerMessageId, port.messages.at(-1)?.messageId);
    assert.equal(port.messages.length, 1);

    // Exhausted after the maximum number of attempts.
    const doomed = await outbox.enqueue(prisma, {
      customerId: customer.id,
      recipient: 'customer@example.test',
      template: 'payment-failed',
      data: { phoneE164: '+33600000000' },
    });
    assert.ok(doomed);
    await prisma.emailOutbox.update({
      where: { id: doomed.id },
      data: { attempts: EMAIL_MAX_ATTEMPTS - 1, nextAttemptAt: new Date(0) },
    });
    port.failNext = 1;
    assert.equal(await outbox.deliverById(doomed.id), 'failed');
    const failed = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: doomed.id } });
    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.attempts, EMAIL_MAX_ATTEMPTS);
  } finally {
    await cleanup(customerIds);
  }
});

test('an abandoned SENDING claim is recovered by the next sweep', async () => {
  const customerIds: string[] = [];
  try {
    const customer = await createCustomer('lease');
    customerIds.push(customer.id);
    const port = new ScriptedEmailPort();
    const outbox = new EmailOutboxService(prisma, port);

    const row = await outbox.enqueue(prisma, {
      customerId: customer.id,
      recipient: 'customer@example.test',
      template: 'welcome',
      data: {},
    });
    assert.ok(row);
    await prisma.emailOutbox.update({
      where: { id: row.id },
      data: { status: 'SENDING', lockedAt: new Date(Date.now() - 10 * 60_000), attempts: 1 },
    });

    const summary = await outbox.deliverDue();
    assert.ok(summary.sent >= 1);
    const recovered = await prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(recovered.status, 'SENT');
    assert.equal(port.messages.filter((message) => message.template === 'welcome').length, 1);
  } finally {
    await cleanup(customerIds);
  }
});

test('templates escape user data and never carry an OTP code', () => {
  const injected = renderEmail('document-rejected', {
    name: 'A <b>bold</b> name',
    documentType: 'ID<script>alert(1)</script>',
    reason: 'Flou & illisible',
  });
  assert.match(injected.subject, /document/i);
  assert.doesNotMatch(injected.html, /<script>/);
  assert.match(injected.html, /&lt;script&gt;/);
  assert.match(injected.html, /Flou &amp; illisible/);

  const codeReady = renderEmail('code-ready', {
    name: 'Client',
    orderNumber: 'VN-2026-000042',
    phoneE164: '+33612345678',
    // Even if a producer accidentally passes the code, the template ignores it.
    code: '483920',
  });
  assert.doesNotMatch(codeReady.text, /483920/);
  assert.doesNotMatch(codeReady.html, /483920/);
  assert.match(codeReady.text, /jamais envoyé par e-mail/);
  assert.match(codeReady.text, /VN-2026-000042/);
});
