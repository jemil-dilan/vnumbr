import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Stores inbound SMS messages received from DIDWW webhooks.
 *
 * DIDWW sends HTTP POST to the configured trunk URL with SMS data in the body.
 * The webhook verifies the DIDWW callback signature before storing.
 */
@Injectable()
export class InboundSmsService {
  private readonly logger = new Logger(InboundSmsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Store an inbound SMS message.
   * Looks up the phone number by E.164 and links the message.
   */
  async storeMessage(input: {
    fromE164?: string;
    toE164: string;
    body: string;
    providerRef?: string;
    receivedAt?: Date;
  }): Promise<{ id: string; phoneNumberId: string }> {
    // Find the phone number by E.164
    const phoneNumber = await this.prisma.phoneNumber.findUnique({
      where: { phoneE164: input.toE164 },
      select: { id: true },
    });

    if (!phoneNumber) {
      this.logger.warn(`Inbound SMS for unknown number: ${input.toE164}`);
      // Still return success to avoid DIDWW retries, but log it
      return { id: '', phoneNumberId: '' };
    }

    const message = await this.prisma.inboundMessage.create({
      data: {
        phoneNumberId: phoneNumber.id,
        direction: 'INBOUND',
        fromE164: input.fromE164 || null,
        toE164: input.toE164,
        body: input.body,
        providerRef: input.providerRef || null,
        receivedAt: input.receivedAt || new Date(),
      },
    });

    this.logger.log(`Stored inbound SMS ${message.id} for ${input.toE164}`);
    return { id: message.id, phoneNumberId: phoneNumber.id };
  }

  /**
   * Store an outbound SMS message after it was sent via the provider.
   */
  async storeOutboundMessage(input: {
    phoneNumberId: string;
    toE164: string;
    body: string;
    providerRef?: string;
  }): Promise<{ id: string }> {
    const message = await this.prisma.inboundMessage.create({
      data: {
        phoneNumberId: input.phoneNumberId,
        direction: 'OUTBOUND',
        fromE164: null,
        toE164: input.toE164,
        body: input.body,
        providerRef: input.providerRef || null,
        receivedAt: new Date(),
      },
    });

    this.logger.log(`Stored outbound SMS ${message.id} to ${input.toE164}`);
    return { id: message.id };
  }

  /**
   * List messages for a phone number, scoped to the customer.
   */
  async listForCustomer(
    customerId: string,
    phoneNumberId: string,
    query: { limit?: number; cursor?: string },
  ): Promise<{ items: Array<Record<string, unknown>>; nextCursor: string | null }> {
    // Verify the phone number belongs to the customer via an active assignment
    const assignment = await this.prisma.numberAssignment.findFirst({
      where: {
        customerId,
        phoneNumberId,
        status: { in: ['ACTIVE', 'RESERVED', 'PENDING_PAYMENT', 'PENDING_DOCUMENTATION'] },
      },
      select: { id: true },
    });

    if (!assignment) {
      return { items: [], nextCursor: null };
    }

    const limit = Math.min(Math.max(query.limit ?? 25, 1), 100);
    const entries = await this.prisma.inboundMessage.findMany({
      where: { phoneNumberId },
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });

    const hasMore = entries.length > limit;
    const page = hasMore ? entries.slice(0, limit) : entries;

    return {
      items: page.map((m) => ({
        id: m.id,
        direction: m.direction,
        fromE164: m.fromE164,
        toE164: m.toE164,
        body: m.body,
        receivedAt: m.receivedAt.toISOString(),
        readAt: m.readAt?.toISOString() ?? null,
      })),
      nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
    };
  }

  /**
   * Mark a message as read.
   */
  async markRead(customerId: string, messageId: string): Promise<void> {
    const message = await this.prisma.inboundMessage.findUnique({
      where: { id: messageId },
      include: { phoneNumber: { include: { assignments: { where: { customerId } } } } },
    });

    if (!message || message.phoneNumber.assignments.length === 0) {
      return; // Not found or not owned — silently ignore
    }

    await this.prisma.inboundMessage.update({
      where: { id: messageId },
      data: { readAt: new Date() },
    });
  }
}
