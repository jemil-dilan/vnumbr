import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { EmailOutboxService } from '../src/email/email-outbox.service.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SupportService } from '../src/support/support.service.js';

const prisma = new PrismaService();
const outbox = new EmailOutboxService(prisma);
const notifications = new NotificationsService(prisma, outbox);
const support = new SupportService(prisma, notifications);
after(async () => { await prisma.$disconnect(); });

interface Fixture {
  customerId: string;
  otherCustomerId: string;
  userId: string;
  adminId: string;
  supportAgentId: string;
}

async function createFixture(): Promise<Fixture> {
  const customer = await prisma.customer.create({ data: { name: `Support ${randomUUID()}`, billingEmail: 'billing-support@example.test' } });
  const otherCustomer = await prisma.customer.create({ data: { name: `Support other ${randomUUID()}` } });
  const user = await prisma.user.create({
    data: { email: `support-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Ticket Owner', status: 'ACTIVE' },
  });
  const admin = await prisma.user.create({
    data: { email: `support-admin-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Support Admin', status: 'ACTIVE' },
  });
  const agent = await prisma.user.create({
    data: { email: `support-agent-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Support Agent', status: 'ACTIVE' },
  });
  return { customerId: customer.id, otherCustomerId: otherCustomer.id, userId: user.id, adminId: admin.id, supportAgentId: agent.id };
}

function auth(customerId: string, userId: string, globalRoles: string[] = []): AuthContext {
  return { userId, sessionId: randomUUID(), customerId, roles: [], globalRoles, transport: 'cookie' };
}

async function cleanup(fx: Fixture): Promise<void> {
  const customerIds = [fx.customerId, fx.otherCustomerId];
  await prisma.auditLog.deleteMany({ where: { customerId: { in: customerIds } } }).catch(() => undefined);
  await prisma.emailOutbox.deleteMany({ where: { customerId: { in: customerIds } } }).catch(() => undefined);
  await prisma.notification.deleteMany({ where: { customerId: { in: customerIds } } });
  await prisma.supportTicket.deleteMany({ where: { customerId: { in: customerIds } } });
  await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  await prisma.user.deleteMany({ where: { id: { in: [fx.adminId, fx.userId, fx.supportAgentId] } } });
}

test('customer opens a ticket: first message, OPEN status, audit entry', async () => {
  const fx = await createFixture();
  try {
    const view = await support.createTicket(
      auth(fx.customerId, fx.userId),
      { subject: 'Numéro non livré', message: 'Je n’ai rien reçu après le paiement.' },
      '203.0.113.10',
    );
    assert.equal(view.status, 'OPEN');
    assert.match(view.reference, /^SUP-[0-9A-F]{12}$/);
    assert.equal(view.messageCount, 1);
    assert.equal(view.messages[0]?.authorRole, 'CUSTOMER');
    assert.equal(view.messages[0]?.body, 'Je n’ai rien reçu après le paiement.');

    const audit = await prisma.auditLog.findFirst({ where: { targetId: view.id, action: 'TICKET_OPENED' } });
    assert.ok(audit, 'TICKET_OPENED must be audited');
    assert.equal(audit.customerId, fx.customerId);

    const list = await support.listTickets(auth(fx.customerId, fx.userId), {});
    assert.equal(list.openCount, 1);
    assert.ok(list.items.some((ticket) => ticket.id === view.id));
  } finally {
    await cleanup(fx);
  }
});

test('subject and message validation and credential rejection', async () => {
  const fx = await createFixture();
  try {
    const customerAuth = auth(fx.customerId, fx.userId);
    await assert.rejects(
      support.createTicket(customerAuth, { subject: 'no', message: 'message correct' }, undefined),
      BadRequestException,
    );
    await assert.rejects(
      support.createTicket(customerAuth, { subject: 'Sujet correct', message: 'x' }, undefined),
      BadRequestException,
    );
    // Shapes below match the service's FORBIDDEN_CONTENT regexes while staying
    // outside the repository secret-scan patterns (pk_ prefix, non-standard
    // BEGIN header): they are fake credentials, not leaked material.
    await assert.rejects(
      support.createTicket(customerAuth, { subject: 'Sujet correct', message: 'voici ma clé pk_test_abcdefghijklmnop' }, undefined),
      BadRequestException,
    );
    await assert.rejects(
      support.createTicket(customerAuth, { subject: 'Sujet correct', message: '-----BEGIN TEST PRIVATE KEY-----' }, undefined),
      BadRequestException,
    );
    const remaining = await prisma.supportTicket.count({ where: { customerId: fx.customerId } });
    assert.equal(remaining, 0, 'no ticket must be created by rejected requests');
  } finally {
    await cleanup(fx);
  }
});

test('cross-tenant ticket access is a 404', async () => {
  const fx = await createFixture();
  try {
    const view = await support.createTicket(
      auth(fx.customerId, fx.userId),
      { subject: 'Ticket privé', message: 'Contenu du ticket.' },
      undefined,
    );
    const intruder = auth(fx.otherCustomerId, fx.supportAgentId);
    await assert.rejects(support.getTicket(intruder, view.id), NotFoundException);
    await assert.rejects(
      support.replyAsCustomer(intruder, view.id, { message: 'tentative' }, undefined),
      NotFoundException,
    );
    await assert.rejects(support.closeTicket(intruder, view.id, undefined), NotFoundException);
  } finally {
    await cleanup(fx);
  }
});

test('customer reply flips ANSWERED back to OPEN and appends the message', async () => {
  const fx = await createFixture();
  try {
    const adminAuth = auth(fx.customerId, fx.adminId, ['ADMIN']);
    const view = await support.createTicket(
      auth(fx.customerId, fx.userId),
      { subject: 'Question de suivi', message: 'Première question.' },
      undefined,
    );
    await support.adminReply(adminAuth, view.id, { message: 'Voici notre réponse.' }, undefined);
    const answered = await support.getTicket(auth(fx.customerId, fx.userId), view.id);
    assert.equal(answered.status, 'ANSWERED');

    const after = await support.replyAsCustomer(
      auth(fx.customerId, fx.userId),
      view.id,
      { message: 'Merci, une précision toutefois.' },
      undefined,
    );
    assert.equal(after.status, 'OPEN', 'a customer reply must reopen the ticket');
    assert.equal(after.messageCount, 3);
    assert.equal(after.messages.at(-1)?.authorRole, 'CUSTOMER');

    const audit = await prisma.auditLog.findFirst({ where: { targetId: view.id, action: 'TICKET_CUSTOMER_REPLIED' } });
    assert.ok(audit, 'TICKET_CUSTOMER_REPLIED must be audited');
  } finally {
    await cleanup(fx);
  }
});

test('close is idempotent and a closed ticket refuses replies', async () => {
  const fx = await createFixture();
  try {
    const customerAuth = auth(fx.customerId, fx.userId);
    const view = await support.createTicket(customerAuth, { subject: 'À clore', message: 'Résolu de mon côté.' }, undefined);
    const first = await support.closeTicket(customerAuth, view.id, undefined);
    assert.equal(first.status, 'CLOSED');
    const second = await support.closeTicket(customerAuth, view.id, undefined);
    assert.deepEqual(second, { status: 'CLOSED' }, 'closing twice must stay idempotent');
    await assert.rejects(
      support.replyAsCustomer(customerAuth, view.id, { message: 'encore moi' }, undefined),
      ConflictException,
    );
  } finally {
    await cleanup(fx);
  }
});

test('admin queue: counts, search, and role denial', async () => {
  const fx = await createFixture();
  try {
    const customerAuth = auth(fx.customerId, fx.userId);
    const created = await support.createTicket(customerAuth, { subject: 'Paiement refusé', message: 'Ma carte est refusée.' }, undefined);
    await support.createTicket(customerAuth, { subject: 'Autre demande', message: 'Question générale.' }, undefined);

    const agentAuth = auth(fx.otherCustomerId, fx.supportAgentId, ['SUPPORT']);
    const queue = await support.adminList(agentAuth, { q: 'paiement' });
    assert.equal(queue.items.length, 1);
    assert.equal(queue.items[0]?.id, created.id);
    assert.equal(queue.counts.open, 2);
    assert.equal(queue.counts.answered, 0);

    const byReference = await support.adminList(agentAuth, { q: created.reference });
    assert.equal(byReference.items.length, 1);

    const byStatus = await support.adminList(agentAuth, { status: 'ANSWERED' });
    assert.equal(byStatus.items.length, 0);

    const detail = await support.adminGet(agentAuth, created.id);
    assert.equal(detail.customer?.id, fx.customerId, 'admin detail includes the customer');

    await assert.rejects(
      support.adminList(auth(fx.customerId, fx.userId, []), {}),
      ForbiddenException,
      'a plain customer session must not read the admin queue',
    );
  } finally {
    await cleanup(fx);
  }
});

test('admin reply notifies the customer in-app, by email and in the audit log', async () => {
  const fx = await createFixture();
  try {
    const adminAuth = auth(fx.otherCustomerId, fx.adminId, ['ADMIN']);
    const view = await support.createTicket(
      auth(fx.customerId, fx.userId),
      { subject: 'Besoin d’aide', message: 'Comment renouveler mon numéro ?' },
      undefined,
    );

    const after = await support.adminReply(adminAuth, view.id, { message: 'Rendez-vous dans vos numéros, bouton Renouveler.' }, '198.51.100.7');
    assert.equal(after.status, 'ANSWERED');

    const notification = await prisma.notification.findFirst({ where: { customerId: fx.customerId, kind: 'SUPPORT_REPLY' } });
    assert.ok(notification, 'SUPPORT_REPLY notification must exist');
    assert.match(notification.body, new RegExp(view.reference));

    const email = await prisma.emailOutbox.findFirst({ where: { customerId: fx.customerId, template: 'ticket-reply' } });
    assert.ok(email, 'ticket-reply email must be queued');
    assert.equal(email.recipient, 'billing-support@example.test');
    assert.equal(email.status, 'PENDING');
    assert.match(email.text, /Rendez-vous dans vos numéros/, 'the email body must carry the reply excerpt');
    assert.ok(!email.text.includes('sk_') && !email.html.includes('sk_'), 'email must never contain credentials');

    const audit = await prisma.auditLog.findFirst({ where: { targetId: view.id, action: 'TICKET_ADMIN_REPLIED' } });
    assert.ok(audit, 'TICKET_ADMIN_REPLIED must be audited');
    assert.equal(audit.actorId, fx.adminId);

    const again = await support.adminReply(adminAuth, view.id, { message: 'Une précision supplémentaire.' }, undefined);
    assert.equal(again.status, 'ANSWERED', 'replies on ANSWERED tickets stay allowed');
  } finally {
    await cleanup(fx);
  }
});

test('admin status change is audited and reflected in the queue', async () => {
  const fx = await createFixture();
  try {
    const adminAuth = auth(fx.otherCustomerId, fx.adminId, ['ADMIN']);
    const view = await support.createTicket(
      auth(fx.customerId, fx.userId),
      { subject: 'Statut à changer', message: 'Ticket de test.' },
      undefined,
    );

    const resolved = await support.adminSetStatus(adminAuth, view.id, { status: 'RESOLVED' }, undefined);
    assert.equal(resolved.status, 'RESOLVED');

    const audit = await prisma.auditLog.findFirst({ where: { targetId: view.id, action: 'TICKET_STATUS_CHANGED' } });
    assert.ok(audit, 'TICKET_STATUS_CHANGED must be audited');

    const queue = await support.adminList(adminAuth, { status: 'RESOLVED' });
    assert.ok(queue.items.some((ticket) => ticket.id === view.id));

    await assert.rejects(
      support.adminSetStatus(adminAuth, view.id, { status: 'NOPE' }, undefined),
      BadRequestException,
    );
  } finally {
    await cleanup(fx);
  }
});
