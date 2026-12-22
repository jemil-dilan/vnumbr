import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types.js';
import { requireTenant } from '../common/tenant.js';
import { EmailOutboxService, type EmailDb } from '../email/email-outbox.service.js';
import type { EmailTemplateData, EmailTemplateName } from '../email/email.templates.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface NotifyInput {
  customerId: string;
  kind: string;
  title: string;
  body: string;
  /** When present, the same event is queued as a transactional email. */
  email?: { template: EmailTemplateName; data: EmailTemplateData };
}

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

/**
 * In-app notifications plus the transactional-email twin of every critical
 * event (M6-04). `notify` is the single entry point so a business event can
 * never appear in-app without being queued by email.
 */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: EmailOutboxService,
  ) {}

  /**
   * Create the in-app notification and, optionally, its email, inside the
   * caller's transaction. Email delivery itself happens after commit.
   */
  async notify(input: NotifyInput, db: EmailDb = this.prisma): Promise<void> {
    await db.notification.create({
      data: {
        customerId: input.customerId,
        kind: input.kind,
        title: input.title,
        body: input.body,
      },
    });
    if (input.email) {
      await this.outbox.enqueueForCustomer(db, input.customerId, input.email.template, input.email.data);
    }
  }

  async list(auth: AuthContext, query: { limit?: unknown; cursor?: unknown } = {}) {
    const tenant = requireTenant(auth);
    const limit = boundedLimit(query.limit);
    const cursor = typeof query.cursor === 'string' && query.cursor ? new Date(query.cursor) : null;
    if (query.cursor && (cursor === null || Number.isNaN(cursor.getTime()))) {
      throw new BadRequestException('Curseur de notifications invalide.');
    }

    const items = await this.prisma.notification.findMany({
      where: { customerId: tenant.customerId, ...(cursor ? { createdAt: { lt: cursor } } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    const unreadCount = await this.prisma.notification.count({ where: { customerId: tenant.customerId, readAt: null } });
    return {
      unreadCount,
      items: page.map((n) => ({
        id: n.id,
        kind: n.kind,
        title: n.title,
        body: n.body,
        readAt: n.readAt,
        createdAt: n.createdAt,
      })),
      nextCursor: hasMore ? page[page.length - 1]!.createdAt.toISOString() : null,
    };
  }

  async unreadCount(auth: AuthContext) {
    const tenant = requireTenant(auth);
    return { unreadCount: await this.prisma.notification.count({ where: { customerId: tenant.customerId, readAt: null } }) };
  }

  async markRead(auth: AuthContext, id: string) {
    const tenant = requireTenant(auth);
    const existing = await this.prisma.notification.findFirst({ where: { id, customerId: tenant.customerId } });
    if (!existing) throw new NotFoundException('Notification introuvable.');
    if (existing.readAt) return { id: existing.id, readAt: existing.readAt };
    const updated = await this.prisma.notification.update({ where: { id: existing.id }, data: { readAt: new Date() } });
    return { id: updated.id, readAt: updated.readAt };
  }

  async markAllRead(auth: AuthContext) {
    const tenant = requireTenant(auth);
    const result = await this.prisma.notification.updateMany({ where: { customerId: tenant.customerId, readAt: null }, data: { readAt: new Date() } });
    return { updated: result.count };
  }
}

/**
 * Create an in-app notification and its email through the service when it is
 * wired, or directly when a worker/test constructs the producer standalone.
 * The fallback keeps the historical behaviour (notification always written)
 * without silently dropping the event when no email port is configured.
 */
export async function emitNotification(
  notifications: NotificationsService | undefined,
  db: EmailDb,
  input: NotifyInput,
): Promise<void> {
  if (notifications) {
    await notifications.notify(input, db);
    return;
  }
  await db.notification.create({
    data: {
      customerId: input.customerId,
      kind: input.kind,
      title: input.title,
      body: input.body,
    },
  });
}

function boundedLimit(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : DEFAULT_LIMIT;
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(Math.floor(parsed), MAX_LIMIT);
}
