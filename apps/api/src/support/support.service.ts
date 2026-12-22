import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth/auth.types.js';
import type { Prisma, SupportTicketStatus } from '../generated/prisma/client.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireTenant } from '../common/tenant.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const STATUSES = new Set<SupportTicketStatus>(['OPEN', 'ANSWERED', 'RESOLVED', 'CLOSED']);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const SUBJECT_MIN = 3;
const SUBJECT_MAX = 120;
const BODY_MIN = 2;
const BODY_MAX = 5000;
const EXCERPT_LENGTH = 280;

const OPEN_STATUSES: SupportTicketStatus[] = ['OPEN', 'ANSWERED', 'RESOLVED'];

/** A ticket row with its context, used by both lists and the thread. */
const TICKET_INCLUDE = {
  order: { select: { id: true, orderNumber: true, status: true } },
  number: { select: { id: true, status: true, phoneNumber: { select: { phoneE164: true } } } },
  _count: { select: { messages: true } },
} satisfies Prisma.SupportTicketInclude;

type TicketWithContext = Prisma.SupportTicketGetPayload<{ include: typeof TICKET_INCLUDE }>;

export function ticketReference(id: string): string {
  return `SUP-${id.replace(/-/g, '').slice(0, 12).toUpperCase()}`;
}

/**
 * In-app support per D-014: customers open a ticket from an order or number,
 * support answers in the admin console, and the customer is notified in-app
 * and by email. Bodies are plain text; no document, OTP or credential is ever
 * attached to a ticket or echoed in the notification email.
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async createTicket(auth: AuthContext, input: unknown, ipAddress: string | undefined) {
    const tenant = requireTenant(auth);
    const body = asRecord(input);
    const subject = boundedText(body.subject, 'Le sujet', SUBJECT_MIN, SUBJECT_MAX);
    const message = boundedText(body.message, 'Le message', BODY_MIN, BODY_MAX);
    assertNoCredential(message);

    const orderId = optionalUuid(body.orderId, 'Commande');
    const numberId = optionalUuid(body.numberId, 'Numéro');
    if (orderId) {
      const order = await this.prisma.order.findFirst({ where: { id: orderId, customerId: tenant.customerId }, select: { id: true } });
      if (!order) throw new NotFoundException('Commande introuvable.');
    }
    if (numberId) {
      const number = await this.prisma.numberAssignment.findFirst({ where: { id: numberId, customerId: tenant.customerId }, select: { id: true } });
      if (!number) throw new NotFoundException('Numéro introuvable.');
    }

    const id = randomUUID();
    const reference = ticketReference(id);
    const ticket = await this.prisma.$transaction(async (tx) => {
      const created = await tx.supportTicket.create({
        data: {
          id,
          customerId: tenant.customerId,
          reference,
          subject,
          status: 'OPEN',
          orderId,
          numberId,
          lastMessageAt: new Date(),
        },
      });
      await tx.supportMessage.create({
        data: { ticketId: created.id, authorRole: 'CUSTOMER', authorId: auth.userId, body: message },
      });
      await tx.auditLog.create({
        data: {
          customerId: tenant.customerId,
          actorId: auth.userId,
          action: 'TICKET_OPENED',
          targetType: 'SUPPORT_TICKET',
          targetId: created.id,
          metadata: { reference, hasOrder: Boolean(orderId), hasNumber: Boolean(numberId) } as Prisma.InputJsonObject,
          ipAddress: ipAddress ?? null,
        },
      });
      return created;
    });
    return this.getTicket(auth, ticket.id);
  }

  async listTickets(auth: AuthContext, query: Record<string, unknown> = {}) {
    const tenant = requireTenant(auth);
    const limit = boundedLimit(query.limit);
    const status = optionalStatus(query.status);
    const cursor = decodeCursor(query.cursor);
    const where: Prisma.SupportTicketWhereInput = {
      customerId: tenant.customerId,
      ...(status ? { status } : {}),
      ...(cursor
        ? {
            OR: [
              { lastMessageAt: { lt: cursor.at } },
              { lastMessageAt: cursor.at, id: { lt: cursor.id } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.supportTicket.findMany({
      where,
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: TICKET_INCLUDE,
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map((ticket) => toListView(ticket)),
      nextCursor: hasMore && last ? encodeCursor(last) : null,
      openCount: await this.prisma.supportTicket.count({
        where: { customerId: tenant.customerId, status: { in: OPEN_STATUSES } },
      }),
    };
  }

  async getTicket(auth: AuthContext, ticketId: string) {
    const tenant = requireTenant(auth);
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: normalizeUuid(ticketId), customerId: tenant.customerId },
      include: {
        ...TICKET_INCLUDE,
        messages: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket introuvable.');
    return toDetailView(ticket);
  }

  async replyAsCustomer(auth: AuthContext, ticketId: string, input: unknown, ipAddress: string | undefined) {
    const tenant = requireTenant(auth);
    const body = asRecord(input);
    const message = boundedText(body.message, 'Le message', BODY_MIN, BODY_MAX);
    assertNoCredential(message);
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: normalizeUuid(ticketId), customerId: tenant.customerId },
    });
    if (!ticket) throw new NotFoundException('Ticket introuvable.');
    if (ticket.status === 'CLOSED') {
      throw new ConflictException('Ce ticket est fermé. Ouvrez-en un nouveau pour continuer.');
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const reply = await tx.supportMessage.create({
        data: { ticketId: ticket.id, authorRole: 'CUSTOMER', authorId: auth.userId, body: message },
      });
      await tx.supportTicket.update({
        where: { id: ticket.id },
        data: { status: 'OPEN', lastMessageAt: now },
      });
      await tx.auditLog.create({
        data: {
          customerId: tenant.customerId,
          actorId: auth.userId,
          action: 'TICKET_CUSTOMER_REPLIED',
          targetType: 'SUPPORT_TICKET',
          targetId: ticket.id,
          metadata: { reference: ticket.reference, messageId: reply.id } as Prisma.InputJsonObject,
          ipAddress: ipAddress ?? null,
        },
      });
    });
    return this.getTicket(auth, ticket.id);
  }

  async closeTicket(auth: AuthContext, ticketId: string, ipAddress: string | undefined) {
    const tenant = requireTenant(auth);
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: normalizeUuid(ticketId), customerId: tenant.customerId },
    });
    if (!ticket) throw new NotFoundException('Ticket introuvable.');
    if (ticket.status === 'CLOSED') return { status: 'CLOSED' };

    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicket.update({ where: { id: ticket.id }, data: { status: 'CLOSED' } });
      await tx.auditLog.create({
        data: {
          customerId: tenant.customerId,
          actorId: auth.userId,
          action: 'TICKET_CLOSED',
          targetType: 'SUPPORT_TICKET',
          targetId: ticket.id,
          metadata: { reference: ticket.reference, previousStatus: ticket.status } as Prisma.InputJsonObject,
          ipAddress: ipAddress ?? null,
        },
      });
    });
    return { status: 'CLOSED' };
  }

  async adminList(auth: AuthContext, query: Record<string, unknown> = {}) {
    assertAdmin(auth, READ_ROLES);
    const limit = boundedLimit(query.limit);
    const status = optionalStatus(query.status);
    const q = typeof query.q === 'string' ? query.q.trim().slice(0, 120) : '';
    const cursor = decodeCursor(query.cursor);
    const where: Prisma.SupportTicketWhereInput = {
      ...(status ? { status } : {}),
      ...(cursor
        ? {
            OR: [
              { lastMessageAt: { lt: cursor.at } },
              { lastMessageAt: cursor.at, id: { lt: cursor.id } },
            ],
          }
        : {}),
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { subject: { contains: q, mode: 'insensitive' } },
                  { reference: { contains: q.toUpperCase() } },
                  { customer: { name: { contains: q, mode: 'insensitive' } } },
                ],
              },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.supportTicket.findMany({
      where,
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        ...TICKET_INCLUDE,
        customer: { select: { id: true, name: true, billingEmail: true } },
      },
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const [open, answered] = await Promise.all([
      this.prisma.supportTicket.count({ where: { status: 'OPEN' } }),
      this.prisma.supportTicket.count({ where: { status: 'ANSWERED' } }),
    ]);
    return {
      items: page.map((ticket) => ({ ...toListView(ticket), customer: ticket.customer })),
      nextCursor: hasMore && last ? encodeCursor(last) : null,
      counts: { open, answered },
    };
  }

  async adminGet(auth: AuthContext, ticketId: string) {
    assertAdmin(auth, READ_ROLES);
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: normalizeUuid(ticketId) },
      include: {
        ...TICKET_INCLUDE,
        customer: { select: { id: true, name: true, billingEmail: true } },
        messages: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket introuvable.');
    return { ...toDetailView(ticket), customer: ticket.customer };
  }

  async adminReply(auth: AuthContext, ticketId: string, input: unknown, ipAddress: string | undefined) {
    assertAdmin(auth, WRITE_ROLES);
    const body = asRecord(input);
    const message = boundedText(body.message, 'Le message', BODY_MIN, BODY_MAX);
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: normalizeUuid(ticketId) },
      include: { customer: { select: { id: true, name: true } } },
    });
    if (!ticket) throw new NotFoundException('Ticket introuvable.');
    if (ticket.status === 'CLOSED') {
      throw new ConflictException('Réouvrez le ticket avant de répondre.');
    }

    const now = new Date();
    const url = new URL(`/account/support/${ticket.id}`, process.env.WEB_ORIGIN ?? 'http://localhost:3001').toString();
    await this.prisma.$transaction(async (tx) => {
      const reply = await tx.supportMessage.create({
        data: { ticketId: ticket.id, authorRole: 'ADMIN', authorId: auth.userId, body: message },
      });
      await tx.supportTicket.update({ where: { id: ticket.id }, data: { status: 'ANSWERED', lastMessageAt: now } });
      await this.notifications.notify({
        customerId: ticket.customerId,
        kind: 'SUPPORT_REPLY',
        title: 'Réponse à votre ticket',
        body: `Notre équipe a répondu au ticket ${ticket.reference}.`,
        email: {
          template: 'ticket-reply',
          data: { ticketReference: ticket.reference, excerpt: excerpt(message), url },
        },
      }, tx);
      await tx.auditLog.create({
        data: {
          customerId: ticket.customerId,
          actorId: auth.userId,
          action: 'TICKET_ADMIN_REPLIED',
          targetType: 'SUPPORT_TICKET',
          targetId: ticket.id,
          metadata: { reference: ticket.reference, messageId: reply.id } as Prisma.InputJsonObject,
          ipAddress: ipAddress ?? null,
        },
      });
    });
    return this.adminGet(auth, ticket.id);
  }

  async adminSetStatus(auth: AuthContext, ticketId: string, input: unknown, ipAddress: string | undefined) {
    assertAdmin(auth, WRITE_ROLES);
    const body = asRecord(input);
    const status = optionalStatus(body.status);
    if (!status) throw new BadRequestException('Statut de ticket invalide.');
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: normalizeUuid(ticketId) },
      select: { id: true, reference: true, customerId: true, status: true },
    });
    if (!ticket) throw new NotFoundException('Ticket introuvable.');
    if (ticket.status === status) return { status };

    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicket.update({ where: { id: ticket.id }, data: { status } });
      await tx.auditLog.create({
        data: {
          customerId: ticket.customerId,
          actorId: auth.userId,
          action: 'TICKET_STATUS_CHANGED',
          targetType: 'SUPPORT_TICKET',
          targetId: ticket.id,
          metadata: { reference: ticket.reference, from: ticket.status, to: status } as Prisma.InputJsonObject,
          ipAddress: ipAddress ?? null,
        },
      });
    });
    return { status };
  }
}

function toListView(ticket: TicketWithContext) {
  return {
    id: ticket.id,
    reference: ticket.reference,
    subject: ticket.subject,
    status: ticket.status,
    order: ticket.order,
    number: ticket.number,
    messageCount: ticket._count.messages,
    lastMessageAt: ticket.lastMessageAt.toISOString(),
    createdAt: ticket.createdAt.toISOString(),
  };
}

function toDetailView(ticket: TicketWithContext & {
  messages: Array<{ id: string; authorRole: string; body: string; createdAt: Date }>;
}) {
  return {
    ...toListView(ticket),
    updatedAt: ticket.updatedAt.toISOString(),
    messages: ticket.messages.map((message) => ({
      id: message.id,
      authorRole: message.authorRole,
      body: message.body,
      createdAt: message.createdAt.toISOString(),
    })),
  };
}

function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function boundedText(value: unknown, label: string, min: number, max: number): string {
  const text = typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
  if (text.length < min) throw new BadRequestException(`${label} est trop court (${min} caractères minimum).`);
  if (text.length > max) throw new BadRequestException(`${label} est trop long (${max} caractères maximum).`);
  return text;
}

function optionalUuid(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new BadRequestException(`${label} invalide.`);
  return normalizeUuid(value);
}

function normalizeUuid(value: string): string {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : (() => { throw new BadRequestException('Identifiant invalide.'); })();
}

function optionalStatus(value: unknown): SupportTicketStatus | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !STATUSES.has(value as SupportTicketStatus)) {
    throw new BadRequestException('Statut de ticket invalide.');
  }
  return value as SupportTicketStatus;
}

function boundedLimit(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : DEFAULT_LIMIT;
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(Math.floor(parsed), MAX_LIMIT);
}

function encodeCursor(ticket: { id: string; lastMessageAt: Date }): string {
  return Buffer.from(`${ticket.lastMessageAt.toISOString()}|${ticket.id}`, 'utf8').toString('base64url');
}

function decodeCursor(raw: unknown): { at: Date; id: string } | null {
  if (typeof raw !== 'string' || !raw) return null;
  const [iso, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
  const at = new Date(iso ?? '');
  if (!id || Number.isNaN(at.getTime())) throw new BadRequestException('Curseur de tickets invalide.');
  return { at, id };
}

function excerpt(body: string): string {
  const singleLine = body.replace(/\s+/g, ' ').trim();
  return singleLine.length > EXCERPT_LENGTH ? `${singleLine.slice(0, EXCERPT_LENGTH)}…` : singleLine;
}

const FORBIDDEN_CONTENT: Array<{ pattern: RegExp; message: string }> = [
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, message: 'Ne collez jamais une clé privée dans un ticket.' },
  { pattern: /\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/, message: 'Ne collez jamais une clé de paiement dans un ticket.' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, message: 'Ne collez jamais un identifiant de service dans un ticket.' },
];

/** Refuse obviously dangerous credentials pasted into a ticket. */
function assertNoCredential(body: string): void {
  for (const rule of FORBIDDEN_CONTENT) {
    if (rule.pattern.test(body)) throw new BadRequestException(rule.message);
  }
}

function assertAdmin(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) {
    throw new ForbiddenException('Accès administrateur requis.');
  }
}
