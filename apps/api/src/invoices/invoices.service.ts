import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Invoice, Prisma } from '../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import { STORAGE_PORT } from '../integrations/ports/tokens.js';
import type { StoragePort } from '../integrations/ports/storage.port.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireTenant } from '../common/tenant.js';
import { centsFromDb, formatCents, normalizeUuid } from '../wallet/money.js';
import { renderPdf, type PdfText } from './invoice-pdf.js';

const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
const LEGAL_MENTIONS_KEY = 'legal_mentions';

export interface InvoiceLine {
  kind: string;
  description: string;
  quantity: number;
  unitAmount: string;
  totalAmount: string;
  currency: string;
}

export interface InvoiceSnapshot {
  customerName: string;
  /** Billing identity of the customer at issuance (M6-06); null on legacy rows. */
  customerBilling: CustomerBillingSnapshot | null;
  providerReference: string | null;
  seller: LegalMentions;
  totals: { subtotal: string; tax: string; total: string };
  issuedAt: string;
}

export interface CustomerBillingSnapshot {
  name: string;
  address: string;
  cityLine: string;
  countryCode: string;
  vatId: string;
}

export interface LegalMentions {
  companyName: string;
  vatId: string;
  address: string;
  terms: string;
}

const DEFAULT_LEGAL_MENTIONS: LegalMentions = {
  companyName: 'VNumber',
  vatId: '',
  address: '',
  terms: 'Facture payable à réception. Les numéros loués sont renouvelés mensuellement jusqu’à résiliation.',
};

export interface InvoiceView {
  id: string;
  invoiceNumber: string;
  status: string;
  total: string;
  currency: string;
  lines: InvoiceLine[];
  totals: { subtotal: string; tax: string; total: string };
  snapshot: InvoiceSnapshot | null;
  order: { id: string; orderNumber: string } | null;
  issuedAt: string;
  paidAt: string | null;
  pdfAvailable: boolean;
}

/**
 * Invoicing (M6-03, D-013). Invoices are immutable snapshots issued from a
 * gapless per-fiscal-year counter inside the issuing transaction. Documents
 * are rendered server-side: HTML on demand, PDF cached in object storage.
 * Nothing ever recomputes or updates a stored invoice.
 */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Optional() @Inject(EmailOutboxService) private readonly outbox?: EmailOutboxService | null,
  ) {}

  // ── Issuing ────────────────────────────────────────────────────────────

  /**
   * Issue the activation invoice inside the caller's transaction. Safe to call
   * twice: the existing invoice for the order is returned unchanged.
   */
  async issueForOrder(tx: Prisma.TransactionClient, orderId: string): Promise<InvoiceView> {
    const existing = await tx.invoice.findFirst({
      where: { orderId },
      orderBy: { issuedAt: 'desc' },
      include: { order: { select: { id: true, orderNumber: true } } },
    });
    if (existing) return this.view(existing, existing.order);

    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true, customer: { select: { name: true } } } });
    if (!order) throw new NotFoundException('Commande introuvable.');

    const issuedAt = order.paidAt ?? new Date();
    const lines: InvoiceLine[] = order.items.map((item) => ({
      kind: item.kind,
      description: item.description,
      quantity: item.quantity,
      unitAmount: formatCents(centsFromDb(item.unitAmount)),
      totalAmount: formatCents(centsFromDb(item.totalAmount)),
      currency: item.currency,
    }));
    const snapshot = await this.buildSnapshot(tx, order.customerId, order.customer.name, order.orderNumber, issuedAt);

    const invoice = await tx.invoice.create({
      data: {
        customerId: order.customerId,
        orderId: order.id,
        invoiceNumber: await nextInvoiceNumber(tx, issuedAt),
        status: 'PAID',
        total: order.total,
        currency: order.currency,
        lines: {
          items: lines,
          subtotal: formatCents(centsFromDb(order.subtotal)),
          tax: formatCents(centsFromDb(order.tax)),
          total: formatCents(centsFromDb(order.total)),
          snapshot,
        } as unknown as Prisma.InputJsonValue,
        paidAt: issuedAt,
      },
    });
    return this.view(invoice, { id: order.id, orderNumber: order.orderNumber });
  }

  /**
   * Issue a monthly renewal invoice inside the caller's transaction. The
   * payment id is unique, so a retried renewal cannot issue a second invoice.
   */
  async issueForRenewal(
    tx: Prisma.TransactionClient,
    input: {
      customerId: string;
      paymentId: string;
      amount: string;
      currency: string;
      description: string;
      periodStart: Date;
      periodEnd: Date;
    },
  ): Promise<InvoiceView> {
    const existing = await tx.invoice.findFirst({ where: { paymentId: input.paymentId } });
    if (existing) return this.view(existing, null);

    const issuedAt = input.periodStart;
    const line: InvoiceLine = {
      kind: 'RENTAL_PERIOD',
      description: input.description,
      quantity: 1,
      unitAmount: input.amount,
      totalAmount: input.amount,
      currency: input.currency,
    };
    const customerName = await tx.customer.findUnique({ where: { id: input.customerId }, select: { name: true } });
    const snapshot = await this.buildSnapshot(tx, input.customerId, customerName?.name ?? '', input.paymentId, issuedAt);

    const invoice = await tx.invoice.create({
      data: {
        customerId: input.customerId,
        paymentId: input.paymentId,
        invoiceNumber: await nextInvoiceNumber(tx, issuedAt),
        status: 'PAID',
        total: input.amount,
        currency: input.currency,
        lines: { items: [line], subtotal: input.amount, tax: '0.00', total: input.amount, snapshot } as unknown as Prisma.InputJsonValue,
        paidAt: issuedAt,
      },
    });
    return this.view(invoice, null);
  }

  /**
   * Issue the top-up invoice (D-013: one invoice per successful wallet top-up).
   * Owns its transaction; idempotent through the unique paymentId.
   */
  async issueForTopUp(input: {
    customerId: string;
    paymentId: string;
    amount: string;
    currency: string;
    provider: string;
    providerReference: string | null;
    paidAt: Date;
  }): Promise<InvoiceView> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.invoice.findFirst({ where: { paymentId: input.paymentId } });
      if (existing) return this.view(existing, null);

      const line: InvoiceLine = {
        kind: 'WALLET_TOP_UP',
        description: `Recharge de portefeuille • ${input.provider}`,
        quantity: 1,
        unitAmount: input.amount,
        totalAmount: input.amount,
        currency: input.currency,
      };
      const customerName = await tx.customer.findUnique({ where: { id: input.customerId }, select: { name: true } });
      const snapshot = await this.buildSnapshot(tx, input.customerId, customerName?.name ?? '', input.providerReference ?? input.paymentId, input.paidAt);

      const invoice = await tx.invoice.create({
        data: {
          customerId: input.customerId,
          paymentId: input.paymentId,
          invoiceNumber: await nextInvoiceNumber(tx, input.paidAt),
          status: 'PAID',
          total: input.amount,
          currency: input.currency,
          lines: { items: [line], subtotal: input.amount, tax: '0.00', total: input.amount, snapshot } as unknown as Prisma.InputJsonValue,
          paidAt: input.paidAt,
        },
      });
      return this.view(invoice, null);
    });
  }

  // ── Customer surface ───────────────────────────────────────────────────

  async listOwned(auth: AuthContext, query: { limit?: unknown; cursor?: unknown }): Promise<{ items: InvoiceView[]; nextCursor: string | null }> {
    const tenant = requireTenant(auth);
    const limit = boundedLimit(query.limit);
    const cursor = typeof query.cursor === 'string' && query.cursor ? new Date(query.cursor) : null;
    if (query.cursor && (cursor === null || Number.isNaN(cursor.getTime()))) {
      throw new BadRequestException('Curseur de factures invalide.');
    }

    const invoices = await this.prisma.invoice.findMany({
      where: { customerId: tenant.customerId, ...(cursor ? { issuedAt: { lt: cursor } } : {}) },
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { order: { select: { id: true, orderNumber: true } } },
    });
    const hasMore = invoices.length > limit;
    const page = hasMore ? invoices.slice(0, limit) : invoices;
    return {
      items: page.map((invoice) => this.view(invoice, invoice.order)),
      nextCursor: hasMore ? page[page.length - 1]!.issuedAt.toISOString() : null,
    };
  }

  async getOwned(auth: AuthContext, invoiceIdInput: unknown): Promise<InvoiceView> {
    const invoice = await this.ownedInvoice(auth, invoiceIdInput);
    return this.view(invoice, invoice.order);
  }

  /** HTML document rendered from the immutable snapshot; served inline. */
  async getOwnedHtml(auth: AuthContext, invoiceIdInput: unknown): Promise<{ html: string; filename: string }> {
    const invoice = await this.ownedInvoice(auth, invoiceIdInput);
    const view = this.view(invoice, invoice.order);
    return { html: renderHtml(view), filename: `${invoice.invoiceNumber}.html` };
  }

  /** PDF document; rendered once then cached in object storage (immutable). */
  async getOwnedPdf(auth: AuthContext, invoiceIdInput: unknown): Promise<{ content: Buffer; filename: string }> {
    const invoice = await this.ownedInvoice(auth, invoiceIdInput);
    const filename = `${invoice.invoiceNumber}.pdf`;
    const storageKey = `invoices/${invoice.invoiceNumber}/${filename}`;

    if (invoice.pdfKey) {
      try {
        return { content: Buffer.from(await this.storage.get(invoice.pdfKey)), filename };
      } catch {
        // Fall through to a re-render; the snapshot is authoritative.
      }
    }

    const view = this.view(invoice, invoice.order);
    const content = renderPdf(pdfLines(view));
    await this.storage.put({ key: storageKey, body: content, contentType: 'application/pdf' });
    if (!invoice.pdfKey) {
      await this.prisma.invoice.update({ where: { id: invoice.id }, data: { pdfKey: storageKey } });
    }
    return { content, filename };
  }

  // ── Email ──────────────────────────────────────────────────────────────

  /**
   * Best-effort issue email through EMAIL_PORT. Never throws: invoice email
   * must not fail the activation, renewal or top-up that just committed.
   * Recipient is the customer's billing email, falling back to the first
   * member's login email. The body carries no secret — only the invoice data
   * the recipient already owns.
   */
  async emailIssuedBestEffort(invoiceId: string): Promise<void> {
    if (!this.outbox?.isConfigured()) return;
    try {
      const invoice = await this.prisma.invoice.findUnique({ where: { id: invoiceId } });
      if (!invoice) return;
      const view = this.view(invoice, null);
      const isTopUp = view.lines.some((line) => line.kind === 'WALLET_TOP_UP');
      const url = new URL(`/account/invoices/${invoice.id}`, process.env.WEB_ORIGIN ?? 'http://localhost:3001').toString();
      await this.outbox.sendNowForCustomer(
        invoice.customerId,
        isTopUp ? 'top-up' : 'invoice-issued',
        {
          invoiceNumber: invoice.invoiceNumber,
          total: view.total,
          amount: view.total,
          currency: view.currency,
          url,
        },
      );
    } catch {
      // Best effort by design; the outbox row (when created) still retries.
    }
  }

  // ── Legal mentions (D-013: admin-editable, no code change) ─────────────

  async getLegalMentions(): Promise<LegalMentions> {
    return this.readLegalMentions();
  }

  async updateLegalMentions(auth: AuthContext, body: unknown): Promise<LegalMentions> {
    assertRole(auth, WRITE_ROLES);
    const candidate = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const mentions: LegalMentions = {
      companyName: boundedText(candidate.companyName, 'Nom de la société', 1, 200),
      vatId: boundedText(candidate.vatId, 'N° de TVA', 0, 60),
      address: boundedText(candidate.address, 'Adresse', 0, 500),
      terms: boundedText(candidate.terms, 'Conditions', 0, 2000),
    };
    await this.prisma.platformSetting.upsert({
      where: { key: LEGAL_MENTIONS_KEY },
      create: { key: LEGAL_MENTIONS_KEY, value: JSON.stringify(mentions), updatedBy: auth.userId },
      update: { value: JSON.stringify(mentions), updatedBy: auth.userId },
    });
    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        action: 'LEGAL_MENTIONS_UPDATED',
        targetType: 'PLATFORM_SETTING',
        targetId: LEGAL_MENTIONS_KEY,
        metadata: {} as Prisma.InputJsonObject,
      },
    });
    return mentions;
  }

  private async readLegalMentions(): Promise<LegalMentions> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key: LEGAL_MENTIONS_KEY } });
    if (!row) return { ...DEFAULT_LEGAL_MENTIONS };
    try {
      const parsed = JSON.parse(row.value) as Partial<LegalMentions>;
      return {
        companyName: typeof parsed.companyName === 'string' && parsed.companyName ? parsed.companyName : DEFAULT_LEGAL_MENTIONS.companyName,
        vatId: typeof parsed.vatId === 'string' ? parsed.vatId : '',
        address: typeof parsed.address === 'string' ? parsed.address : '',
        terms: typeof parsed.terms === 'string' ? parsed.terms : DEFAULT_LEGAL_MENTIONS.terms,
      };
    } catch {
      return { ...DEFAULT_LEGAL_MENTIONS };
    }
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private async buildSnapshot(
    tx: Prisma.TransactionClient,
    customerId: string,
    customerName: string,
    providerReference: string | null,
    issuedAt: Date,
    totals?: { subtotal: string; tax: string; total: string },
  ): Promise<InvoiceSnapshot> {
    const billing = await tx.customer.findUnique({
      where: { id: customerId },
      select: {
        billingName: true,
        billingAddress: true,
        billingCity: true,
        billingPostalCode: true,
        billingVatId: true,
        countryCode: true,
      },
    });
    const customerBilling: CustomerBillingSnapshot | null = billing
      ? {
          name: billing.billingName?.trim() || customerName,
          address: billing.billingAddress?.trim() ?? '',
          cityLine: [billing.billingPostalCode?.trim(), billing.billingCity?.trim()].filter(Boolean).join(' '),
          countryCode: billing.countryCode?.trim() ?? '',
          vatId: billing.billingVatId?.trim() ?? '',
        }
      : null;
    return {
      customerName,
      customerBilling,
      providerReference,
      seller: await this.readLegalMentions(),
      totals: totals ?? { subtotal: '', tax: '', total: '' },
      issuedAt: issuedAt.toISOString(),
    };
  }

  private async ownedInvoice(auth: AuthContext, invoiceIdInput: unknown): Promise<Invoice & { order: { id: string; orderNumber: string } | null }> {
    const tenant = requireTenant(auth);
    const invoiceId = normalizeUuid(invoiceIdInput, 'invoiceId');
    const invoice = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, customerId: tenant.customerId },
      include: { order: { select: { id: true, orderNumber: true } } },
    });
    // Another tenant's invoice is indistinguishable from a missing one.
    if (!invoice) throw new NotFoundException('Facture introuvable.');
    return invoice;
  }

  private view(invoice: Invoice & { order?: { id: string; orderNumber: string } | null }, order: { id: string; orderNumber: string } | null): InvoiceView {
    const raw = invoice.lines as Record<string, unknown>;
    return {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      total: formatCents(centsFromDb(invoice.total)),
      currency: invoice.currency,
      lines: readLines(raw),
      totals: readTotals(raw),
      snapshot: readSnapshot(raw),
      order: order ?? (invoice.order ? { id: invoice.order.id, orderNumber: invoice.order.orderNumber } : null),
      issuedAt: invoice.issuedAt.toISOString(),
      paidAt: invoice.paidAt?.toISOString() ?? null,
      pdfAvailable: Boolean(invoice.pdfKey),
    };
  }
}

/**
 * Gapless invoice number for the fiscal year of `issuedAt` (D-013:
 * `VN-2026-000001`). The counter row is locked FOR UPDATE inside the caller's
 * transaction, so concurrent issuers serialize and a rollback reverts the
 * counter together with the invoice: no gaps, no duplicates.
 */
async function nextInvoiceNumber(tx: Prisma.TransactionClient, issuedAt: Date): Promise<string> {
  const year = issuedAt.getUTCFullYear();
  await tx.$executeRaw`INSERT INTO "InvoiceSequence" ("fiscalYear", "lastNumber", "updatedAt") VALUES (${year}, 0, NOW()) ON CONFLICT ("fiscalYear") DO NOTHING`;
  const rows = await tx.$queryRaw<Array<{ lastNumber: bigint | number }>>`SELECT "lastNumber" FROM "InvoiceSequence" WHERE "fiscalYear" = ${year} FOR UPDATE`;
  const current = rows[0] ? Number(rows[0].lastNumber) : 0;
  const next = current + 1;
  await tx.$executeRaw`UPDATE "InvoiceSequence" SET "lastNumber" = ${next}, "updatedAt" = NOW() WHERE "fiscalYear" = ${year}`;
  return `VN-${year}-${String(next).padStart(6, '0')}`;
}

// ── Snapshot readers ─────────────────────────────────────────────────────

function readLines(raw: unknown): InvoiceLine[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const items = (raw as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item): InvoiceLine[] => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (typeof row.description !== 'string' || typeof row.totalAmount !== 'string') return [];
    return [{
      kind: typeof row.kind === 'string' ? row.kind : 'ITEM',
      description: row.description,
      quantity: typeof row.quantity === 'number' ? row.quantity : 1,
      unitAmount: typeof row.unitAmount === 'string' ? row.unitAmount : row.totalAmount,
      totalAmount: row.totalAmount,
      currency: typeof row.currency === 'string' ? row.currency : 'EUR',
    }];
  });
}

function readTotals(raw: unknown): { subtotal: string; tax: string; total: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { subtotal: '0.00', tax: '0.00', total: '0.00' };
  const row = raw as Record<string, unknown>;
  return {
    subtotal: typeof row.subtotal === 'string' ? row.subtotal : '0.00',
    tax: typeof row.tax === 'string' ? row.tax : '0.00',
    total: typeof row.total === 'string' ? row.total : '0.00',
  };
}

function readSnapshot(raw: unknown): InvoiceSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = (raw as { snapshot?: unknown }).snapshot;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const seller = (row.seller && typeof row.seller === 'object' && !Array.isArray(row.seller) ? row.seller : {}) as Record<string, unknown>;
  const totals = (row.totals && typeof row.totals === 'object' && !Array.isArray(row.totals) ? row.totals : {}) as Record<string, unknown>;
  const billingRow = row.customerBilling && typeof row.customerBilling === 'object' && !Array.isArray(row.customerBilling) ? row.customerBilling as Record<string, unknown> : null;
  return {
    customerName: typeof row.customerName === 'string' ? row.customerName : '',
    customerBilling: billingRow ? {
      name: typeof billingRow.name === 'string' ? billingRow.name : '',
      address: typeof billingRow.address === 'string' ? billingRow.address : '',
      cityLine: typeof billingRow.cityLine === 'string' ? billingRow.cityLine : '',
      countryCode: typeof billingRow.countryCode === 'string' ? billingRow.countryCode : '',
      vatId: typeof billingRow.vatId === 'string' ? billingRow.vatId : '',
    } : null,
    providerReference: typeof row.providerReference === 'string' ? row.providerReference : null,
    seller: {
      companyName: typeof seller.companyName === 'string' ? seller.companyName : 'VNumber',
      vatId: typeof seller.vatId === 'string' ? seller.vatId : '',
      address: typeof seller.address === 'string' ? seller.address : '',
      terms: typeof seller.terms === 'string' ? seller.terms : '',
    },
    totals: {
      subtotal: typeof totals.subtotal === 'string' ? totals.subtotal : '',
      tax: typeof totals.tax === 'string' ? totals.tax : '',
      total: typeof totals.total === 'string' ? totals.total : '',
    },
    issuedAt: typeof row.issuedAt === 'string' ? row.issuedAt : '',
  };
}

// ── HTML document ────────────────────────────────────────────────────────

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function money(value: string, currency: string): string {
  return `${value} ${currency}`;
}

/** Customer block for the invoice renderers: billing profile lines, falling back to the bare name. */
function customerBlockLines(invoice: InvoiceView): string[] {
  const billing = invoice.snapshot?.customerBilling;
  if (!billing) return [invoice.snapshot?.customerName || 'Client'];
  return [
    billing.name || invoice.snapshot?.customerName || 'Client',
    ...(billing.vatId ? [`TVA : ${billing.vatId}`] : []),
    ...(billing.address ? billing.address.split('\n') : []),
    ...[billing.cityLine, billing.countryCode].filter(Boolean),
  ];
}

export function renderHtml(invoice: InvoiceView): string {
  const seller = invoice.snapshot?.seller ?? { companyName: 'VNumber', vatId: '', address: '', terms: '' };
  const customerName = invoice.snapshot?.customerName || 'Client';
  const rows = invoice.lines.map((line) => `
        <tr>
          <td>${escapeHtml(line.description)}</td>
          <td class="num">${line.quantity}</td>
          <td class="num">${escapeHtml(money(line.unitAmount, line.currency))}</td>
          <td class="num">${escapeHtml(money(line.totalAmount, line.currency))}</td>
        </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Facture ${escapeHtml(invoice.invoiceNumber)}</title>
<style>
  body { font-family: Helvetica, Arial, sans-serif; color: #102137; margin: 2rem auto; max-width: 44rem; padding: 0 1rem; }
  h1 { font-size: 1.5rem; letter-spacing: -0.03em; margin: 0 0 .25rem; }
  .muted { color: #64758a; font-size: .9rem; margin: 0 0 1.5rem; }
  .parties { display: flex; flex-wrap: wrap; gap: 2rem; margin-bottom: 1.5rem; }
  .parties h2 { font-size: .8rem; text-transform: uppercase; letter-spacing: .07em; color: #64758a; margin: 0 0 .35rem; }
  .parties p { margin: 0; line-height: 1.5; white-space: pre-line; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 1rem; }
  th, td { text-align: left; padding: .55rem .5rem; border-bottom: 1px solid #dbe3ec; font-size: .92rem; }
  th { font-size: .78rem; text-transform: uppercase; letter-spacing: .05em; color: #64758a; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tfoot td { font-weight: 700; border-bottom: none; }
  .terms { margin-top: 1.5rem; color: #64758a; font-size: .82rem; line-height: 1.5; white-space: pre-line; }
</style>
</head>
<body>
  <h1>Facture ${escapeHtml(invoice.invoiceNumber)}</h1>
  <p class="muted">Émise le ${escapeHtml(new Date(invoice.issuedAt).toLocaleDateString('fr-FR'))}${invoice.paidAt ? ` · Payée le ${escapeHtml(new Date(invoice.paidAt).toLocaleDateString('fr-FR'))}` : ''} · Statut : ${escapeHtml(invoice.status)}</p>
  <div class="parties">
    <div>
      <h2>Émetteur</h2>
      <p>${escapeHtml(seller.companyName)}${seller.vatId ? `\nTVA : ${escapeHtml(seller.vatId)}` : ''}${seller.address ? `\n${escapeHtml(seller.address)}` : ''}</p>
    </div>
    <div>
      <h2>Client</h2>
      <p>${customerBlockLines(invoice).map((line) => escapeHtml(line)).join('\n')}</p>
    </div>
  </div>
  <table>
    <thead>
      <tr><th>Description</th><th class="num">Qté</th><th class="num">Prix unitaire</th><th class="num">Total</th></tr>
    </thead>
    <tbody>${rows}
    </tbody>
    <tfoot>
      <tr><td colspan="3" class="num">Sous-total HT</td><td class="num">${escapeHtml(money(invoice.totals.subtotal || invoice.total, invoice.currency))}</td></tr>
      <tr><td colspan="3" class="num">TVA</td><td class="num">${escapeHtml(money(invoice.totals.tax || '0.00', invoice.currency))}</td></tr>
      <tr><td colspan="3" class="num">Total TTC</td><td class="num">${escapeHtml(money(invoice.totals.total || invoice.total, invoice.currency))}</td></tr>
    </tfoot>
  </table>
  ${invoice.order ? `<p class="muted">Commande : ${escapeHtml(invoice.order.orderNumber)}${invoice.snapshot?.providerReference ? ` · Référence : ${escapeHtml(invoice.snapshot.providerReference)}` : ''}</p>` : ''}
  <p class="terms">${escapeHtml(seller.terms)}</p>
</body>
</html>`;
}

// ── PDF layout ───────────────────────────────────────────────────────────

function pdfLines(invoice: InvoiceView): PdfText[] {
  const seller = invoice.snapshot?.seller ?? { companyName: 'VNumber', vatId: '', address: '', terms: '' };
  const customerName = invoice.snapshot?.customerName || 'Client';
  const lines: PdfText[] = [];
  let y = 800;

  const push = (text: string, options: { size?: number; bold?: boolean; indent?: number } = {}) => {
    lines.push({ text, x: options.indent ?? 48, y, size: options.size ?? 10, bold: options.bold });
    y -= (options.size ?? 10) + 9;
  };

  push(`Facture ${invoice.invoiceNumber}`, { size: 18, bold: true });
  push(`Émise le ${new Date(invoice.issuedAt).toLocaleDateString('fr-FR')}${invoice.paidAt ? ` - Payée le ${new Date(invoice.paidAt).toLocaleDateString('fr-FR')}` : ''} - Statut : ${invoice.status}`, { size: 9 });
  y -= 10;
  push('Émetteur', { size: 8, bold: true });
  push(seller.companyName);
  if (seller.vatId) push(`TVA : ${seller.vatId}`);
  if (seller.address) push(seller.address.replace(/\n/g, ', '));
  y -= 6;
  push('Client', { size: 8, bold: true });
  // The A4 page fits ~10 pushed lines before the items table; cap the client
  // block so a 500-character address cannot push the totals off the page.
  for (const line of customerBlockLines(invoice).slice(0, 7)) {
    push(line.slice(0, 70));
  }
  y -= 14;

  push('Description', { size: 8, bold: true });
  for (const line of invoice.lines) {
    push(`${line.description} - ${line.quantity} x ${money(line.unitAmount, line.currency)} = ${money(line.totalAmount, line.currency)}`);
  }
  y -= 8;
  push(`Sous-total HT : ${money(invoice.totals.subtotal || invoice.total, invoice.currency)}`, { bold: true });
  push(`TVA : ${money(invoice.totals.tax || '0.00', invoice.currency)}`, { bold: true });
  push(`Total TTC : ${money(invoice.totals.total || invoice.total, invoice.currency)}`, { size: 12, bold: true });
  if (invoice.order) {
    y -= 8;
    push(`Commande : ${invoice.order.orderNumber}`);
  }
  if (invoice.snapshot?.providerReference) {
    push(`Référence : ${invoice.snapshot.providerReference}`);
  }
  y -= 16;
  if (seller.terms) {
    for (const chunk of seller.terms.split('\n').slice(0, 4)) {
      push(chunk.slice(0, 110), { size: 8 });
    }
  }
  return lines;
}

// ── Small validators ─────────────────────────────────────────────────────

function boundedLimit(value: unknown): number {
  const parsed = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) return 25;
  return parsed;
}

function boundedText(value: unknown, field: string, min: number, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < min || text.length > max) {
    throw new BadRequestException(`${field} invalide : ${min} à ${max} caractères.`);
  }
  return text;
}

function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) {
    throw new ForbiddenException('Accès réservé aux administrateurs.');
  }
}
