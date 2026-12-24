import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { displayCurrency } from '../common/display-currency.js';
import { FxService } from '../integrations/fx/fx.service.js';
import {
  centsFromDb,
  formatCents,
  normalizeCurrency,
  normalizeIdempotencyKey,
  normalizeReference,
  normalizeUuid,
  parseCents,
  type WalletMovementType,
} from './money.js';
import type {
  WalletAdjustInput,
  WalletEntrySnapshot,
  WalletMovementInput,
  WalletMovementResult,
  WalletReconciliation,
  WalletSnapshot,
} from './wallet.types.js';

interface WalletRow {
  id: string;
  available: unknown;
  reserved: unknown;
  version: number;
}

interface LedgerRecord {
  id: string;
  type: string;
  amount: unknown;
  availableAfter: unknown;
  reservedAfter: unknown;
  referenceType: string | null;
  referenceId: string | null;
  idempotencyKey: string;
  originalCurrency: string | null;
  originalAmount: unknown | null;
  fxRate: unknown | null;
  createdAt: Date;
  wallet: { customerId: string; currency: string; available: unknown; reserved: unknown; version: number };
}

interface MovementExpectation {
  customerId: string;
  type: WalletMovementType;
  amountCents: bigint;
  idempotencyKey: string;
  referenceType: string | null;
  referenceId: string | null;
  originalCurrency?: string | null;
  originalAmountCents?: bigint | null;
  fxRate?: string | null;
}

/** Base currency for all wallets (D-019). */
const BASE_CURRENCY = 'EUR';

/**
 * The wallet is the money boundary. Every movement runs in one transaction
 * that locks the wallet row, checks the balance, bumps the version and appends
 * an immutable ledger entry. Nothing here trusts a client-supplied balance.
 *
 * D-019: Single wallet per customer, stored in EUR (base currency).
 * Amounts in other currencies are converted to EUR automatically.
 */
@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fx: FxService,
  ) {}

  topUp(input: WalletMovementInput): Promise<WalletMovementResult> {
    return this.move('TOP_UP', input);
  }

  reserve(input: WalletMovementInput): Promise<WalletMovementResult> {
    return this.move('RESERVE', input);
  }

  capture(input: WalletMovementInput): Promise<WalletMovementResult> {
    return this.move('CAPTURE', input);
  }

  release(input: WalletMovementInput): Promise<WalletMovementResult> {
    return this.move('RELEASE', input);
  }

  refund(input: WalletMovementInput): Promise<WalletMovementResult> {
    return this.move('REFUND', input);
  }

  /** Directly debit available funds (used for rental renewals, not orders). */
  debit(input: WalletMovementInput): Promise<WalletMovementResult> {
    return this.move('DEBIT', input);
  }

  adjust(input: WalletAdjustInput): Promise<WalletMovementResult> {
    if (input.direction !== 'CREDIT' && input.direction !== 'DEBIT') {
      throw new BadRequestException('Sens d’ajustement invalide.');
    }
    const reason = normalizeReference(input.reason, 'reason');
    if (!reason || reason.length < 3) {
      throw new BadRequestException('Champ reason invalide : 3 caractères minimum.');
    }
    return this.move(
      'ADJUSTMENT',
      {
        customerId: input.customerId,
        currency: BASE_CURRENCY,
        amount: input.amount,
        idempotencyKey: input.idempotencyKey,
        referenceType: input.direction === 'CREDIT' ? 'ADJUSTMENT_CREDIT' : 'ADJUSTMENT_DEBIT',
        referenceId: reason,
      },
      input.direction,
    );
  }

  /**
   * Get the customer's single wallet. Always in EUR (base currency).
   * The response includes the balance converted to the customer's
   * preferred display currency.
   */
  async getWallet(customerIdInput: string, currencyInput?: unknown): Promise<{
    wallet: WalletSnapshot;
    displayCurrency: string;
    displayAvailable: string;
    displayReserved: string;
  }> {
    const customerId = normalizeUuid(customerIdInput);
    const requestedCurrency = currencyInput === undefined || currencyInput === null || currencyInput === ''
      ? null
      : normalizeCurrency(currencyInput);
    const [customer, wallet] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: customerId }, select: { preferredCurrency: true } }),
      this.prisma.wallet.findUnique({ where: { customerId } }),
    ]);

    const display = requestedCurrency ?? displayCurrency(customer?.preferredCurrency);
    const snapshot = wallet ? this.snapshot(wallet) : emptySnapshot(customerId);

    // Convert EUR balance to the requested/display currency. This fails closed
    // when the live FX rate is unavailable so checkout never compares amounts
    // in mismatched currencies.
    let displayAvailable = snapshot.available;
    let displayReserved = snapshot.reserved;
    if (display !== BASE_CURRENCY) {
      const availableCents = centsFromDb(snapshot.available);
      const reservedCents = centsFromDb(snapshot.reserved);
      const [convAvailable, convReserved] = await Promise.all([
        this.fx.convertCents(availableCents, BASE_CURRENCY, display),
        this.fx.convertCents(reservedCents, BASE_CURRENCY, display),
      ]);
      displayAvailable = formatCents(convAvailable.centsOut);
      displayReserved = formatCents(convReserved.centsOut);
    }

    return {
      wallet: snapshot,
      displayCurrency: display,
      displayAvailable,
      displayReserved,
    };
  }

  /**
   * List the customer's wallet (single wallet, D-019).
   * Kept for API compatibility — returns one wallet in an array.
   */
  async listWallets(customerIdInput: string): Promise<{ wallets: WalletSnapshot[]; displayCurrency: string }> {
    const result = await this.getWallet(customerIdInput);
    return {
      wallets: [result.wallet],
      displayCurrency: result.displayCurrency,
    };
  }

  async getLedger(customerIdInput: string, query: { limit?: unknown; cursor?: unknown }): Promise<{
    items: WalletEntrySnapshot[];
    nextCursor: string | null;
  }> {
    const customerId = normalizeUuid(customerIdInput);
    const limit = boundedInteger(query.limit, 25, 1, 100);
    const cursor = normalizeCursor(query.cursor);

    const wallet = await this.prisma.wallet.findUnique({ where: { customerId } });
    if (!wallet) {
      return { items: [], nextCursor: null };
    }

    const entries = await this.prisma.walletLedger.findMany({
      where: { walletId: wallet.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });

    const hasMore = entries.length > limit;
    const page = hasMore ? entries.slice(0, limit) : entries;
    return {
      items: page.map((entry) => this.entrySnapshot(entry, BASE_CURRENCY)),
      nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
    };
  }

  /** Recomputes the balance from the ledger and compares it with the cache. */
  async reconcile(customerIdInput: string): Promise<WalletReconciliation> {
    const customerId = normalizeUuid(customerIdInput);
    const wallet = await this.prisma.wallet.findUnique({ where: { customerId } });
    const storedAvailable = wallet ? centsFromDb(wallet.available) : 0n;
    const storedReserved = wallet ? centsFromDb(wallet.reserved) : 0n;
    if (!wallet) {
      return {
        customerId,
        currency: BASE_CURRENCY,
        storedAvailable: '0.00',
        storedReserved: '0.00',
        ledgerAvailable: '0.00',
        ledgerReserved: '0.00',
        consistent: true,
      };
    }

    const entries = await this.prisma.walletLedger.findMany({
      where: { walletId: wallet.id },
      select: { type: true, amount: true, referenceType: true },
    });
    let ledgerAvailable = 0n;
    let ledgerReserved = 0n;
    for (const entry of entries) {
      const amount = centsFromDb(entry.amount);
      switch (entry.type) {
        case 'TOP_UP':
        case 'REFUND':
          ledgerAvailable += amount;
          break;
        case 'RESERVE':
          ledgerAvailable -= amount;
          ledgerReserved += amount;
          break;
        case 'CAPTURE':
          ledgerReserved -= amount;
          break;
        case 'RELEASE':
          ledgerAvailable += amount;
          ledgerReserved -= amount;
          break;
        case 'DEBIT':
          ledgerAvailable -= amount;
          break;
        case 'ADJUSTMENT':
          if (entry.referenceType === 'ADJUSTMENT_CREDIT') ledgerAvailable += amount;
          else if (entry.referenceType === 'ADJUSTMENT_DEBIT') ledgerAvailable -= amount;
          else throw new ConflictException('Écriture d’ajustement sans direction.');
          break;
        default:
          throw new ConflictException(`Type d’écriture inconnu : ${String(entry.type)}.`);
      }
    }

    return {
      customerId,
      currency: BASE_CURRENCY,
      storedAvailable: formatCents(storedAvailable),
      storedReserved: formatCents(storedReserved),
      ledgerAvailable: formatCents(ledgerAvailable),
      ledgerReserved: formatCents(ledgerReserved),
      consistent: ledgerAvailable === storedAvailable && ledgerReserved === storedReserved,
    };
  }

  /**
   * Credit a top-up from a payment. The move() method handles currency
   * conversion to EUR (base currency) automatically.
   */
  async topUpFromPayment(input: {
    customerId: string;
    amount: string;
    currency: string;
    idempotencyKey: string;
    paymentId: string;
  }): Promise<WalletMovementResult> {
    return this.move('TOP_UP', {
      customerId: input.customerId,
      currency: input.currency,
      amount: input.amount,
      idempotencyKey: input.idempotencyKey,
      referenceType: 'PAYMENT',
      referenceId: input.paymentId,
    });
  }

  private async move(
    type: WalletMovementType,
    input: WalletMovementInput & {
      originalCurrency?: string | null;
      originalAmountCents?: bigint | null;
      fxRate?: string | null;
    },
    direction?: 'CREDIT' | 'DEBIT',
  ): Promise<WalletMovementResult> {
    const customerId = normalizeUuid(input.customerId);
    // D-019: Always use base currency for the wallet.
    // If the input currency differs from EUR, convert the amount first.
    const inputCurrency = normalizeCurrency(input.currency);
    let amountCents = parseCents(input.amount);
    let originalCurrency: string | null = input.originalCurrency ?? null;
    let originalAmountCents: bigint | null = input.originalAmountCents ?? null;
    let fxRate: string | null = input.fxRate ?? null;

    // Convert to EUR if needed
    if (inputCurrency !== BASE_CURRENCY) {
      const conversion = await this.fx.convertCents(amountCents, inputCurrency, BASE_CURRENCY);
      originalCurrency = inputCurrency;
      originalAmountCents = amountCents;
      fxRate = conversion.rate;
      amountCents = conversion.centsOut;
    }

    const currency = BASE_CURRENCY;
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const referenceType = normalizeReference(input.referenceType, 'referenceType');
    const referenceId = normalizeReference(input.referenceId, 'referenceId');
    const expectation: MovementExpectation = {
      customerId,
      type,
      amountCents,
      idempotencyKey,
      referenceType,
      referenceId,
      originalCurrency,
      originalAmountCents,
      fxRate,
    };

    const replay = await this.findReplay(expectation);
    if (replay) return replay;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // A credit can open the wallet. A debit without a wallet is a balance error.
        if (type === 'TOP_UP' || type === 'REFUND' || (type === 'ADJUSTMENT' && direction === 'CREDIT')) {
          await tx.$executeRaw`
            INSERT INTO "Wallet" ("id", "customerId", "currency", "available", "reserved", "version", "createdAt", "updatedAt")
            VALUES (${randomUUID()}::uuid, ${customerId}::uuid, 'EUR', 0, 0, 0, NOW(), NOW())
            ON CONFLICT ("customerId") DO NOTHING
          `;
        }

        const [wallet] = await tx.$queryRaw<WalletRow[]>`
          SELECT "id", "available", "reserved", "version"
          FROM "Wallet"
          WHERE "customerId" = ${customerId}::uuid
          FOR UPDATE
        `;
        if (!wallet) throw new ConflictException('Solde disponible insuffisant.');

        // Another transaction with the same key may have committed while we waited.
        const raced = await tx.walletLedger.findUnique({
          where: { idempotencyKey },
          include: { wallet: true },
        });
        if (raced) {
          this.assertReplayMatches(raced, expectation);
          return this.resultFromEntry(raced, true);
        }

        const available = centsFromDb(wallet.available);
        const reserved = centsFromDb(wallet.reserved);
        let nextAvailable = available;
        let nextReserved = reserved;

        switch (type) {
          case 'TOP_UP':
          case 'REFUND':
            nextAvailable += amountCents;
            break;
          case 'RESERVE':
            if (available < amountCents) throw new ConflictException('Solde disponible insuffisant.');
            nextAvailable -= amountCents;
            nextReserved += amountCents;
            break;
          case 'CAPTURE':
            if (reserved < amountCents) throw new ConflictException('Montant réservé insuffisant.');
            nextReserved -= amountCents;
            break;
          case 'RELEASE':
            if (reserved < amountCents) throw new ConflictException('Montant réservé insuffisant.');
            nextReserved -= amountCents;
            nextAvailable += amountCents;
            break;
          case 'DEBIT':
            if (available < amountCents) throw new ConflictException('Solde disponible insuffisant.');
            nextAvailable -= amountCents;
            break;
          case 'ADJUSTMENT':
            if (direction === 'CREDIT') nextAvailable += amountCents;
            else {
              if (available < amountCents) throw new ConflictException('Solde disponible insuffisant.');
              nextAvailable -= amountCents;
            }
            break;
          default:
            throw new ConflictException(`Type de mouvement non géré : ${type}.`);
        }

        if (nextAvailable < 0n || nextReserved < 0n) throw new ConflictException('Solde insuffisant.');
        if (nextAvailable > 999_999_999_999n || nextReserved > 999_999_999_999n) {
          throw new ConflictException('Plafond du portefeuille atteint.');
        }

        const updated = await tx.wallet.updateMany({
          where: { id: wallet.id, version: wallet.version },
          data: {
            available: formatCents(nextAvailable),
            reserved: formatCents(nextReserved),
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw new ConflictException('Le portefeuille a été modifié. Réessayez.');

        const entry = await tx.walletLedger.create({
          data: {
            walletId: wallet.id,
            type,
            amount: formatCents(amountCents),
            availableAfter: formatCents(nextAvailable),
            reservedAfter: formatCents(nextReserved),
            referenceType,
            referenceId,
            idempotencyKey,
            originalCurrency,
            originalAmount: originalAmountCents != null ? formatCents(originalAmountCents) : null,
            fxRate,
          },
        });

        return {
          idempotent: false,
          wallet: {
            customerId,
            currency: BASE_CURRENCY,
            available: formatCents(nextAvailable),
            reserved: formatCents(nextReserved),
            version: wallet.version + 1,
            exists: true,
          },
          entry: this.entrySnapshot(entry, BASE_CURRENCY),
        };
      });
    } catch (error) {
      if (isUniqueConflict(error)) {
        const raced = await this.findReplay(expectation);
        if (raced) return raced;
        throw new ConflictException('Cette clé d’idempotence est déjà utilisée.');
      }
      throw error;
    }
  }

  private async findReplay(expectation: MovementExpectation): Promise<WalletMovementResult | null> {
    const existing = await this.prisma.walletLedger.findUnique({
      where: { idempotencyKey: expectation.idempotencyKey },
      include: { wallet: true },
    });
    if (!existing) return null;
    this.assertReplayMatches(existing, expectation);
    return this.resultFromEntry(existing, true);
  }

  private assertReplayMatches(existing: LedgerRecord, expectation: MovementExpectation): void {
    const same = existing.wallet.customerId === expectation.customerId
      && existing.type === expectation.type
      && centsFromDb(existing.amount) === expectation.amountCents
      && (existing.referenceType ?? null) === expectation.referenceType
      && (existing.referenceId ?? null) === expectation.referenceId;
    if (!same) {
      throw new ConflictException('Cette clé d’idempotence a déjà été utilisée pour une autre opération.');
    }
  }

  private resultFromEntry(entry: LedgerRecord, idempotent: boolean): WalletMovementResult {
    return {
      idempotent,
      wallet: this.snapshot(entry.wallet),
      entry: this.entrySnapshot(entry, BASE_CURRENCY),
    };
  }

  private snapshot(wallet: { customerId: string; currency: string; available: unknown; reserved: unknown; version: number }): WalletSnapshot {
    return {
      customerId: wallet.customerId,
      currency: wallet.currency,
      available: formatCents(centsFromDb(wallet.available)),
      reserved: formatCents(centsFromDb(wallet.reserved)),
      version: wallet.version,
      exists: true,
    };
  }

  private entrySnapshot(entry: {
    id: string;
    type: string;
    amount: unknown;
    availableAfter: unknown;
    reservedAfter: unknown;
    referenceType: string | null;
    referenceId: string | null;
    idempotencyKey: string;
    originalCurrency: string | null;
    originalAmount: unknown | null;
    fxRate: unknown | null;
    createdAt: Date;
  }, currency: string): WalletEntrySnapshot {
    return {
      id: entry.id,
      type: entry.type as WalletMovementType,
      amount: formatCents(centsFromDb(entry.amount)),
      availableAfter: formatCents(centsFromDb(entry.availableAfter)),
      reservedAfter: formatCents(centsFromDb(entry.reservedAfter)),
      currency,
      referenceType: entry.referenceType,
      referenceId: entry.referenceId,
      idempotencyKey: entry.idempotencyKey,
      originalCurrency: entry.originalCurrency,
      originalAmount: entry.originalAmount != null ? formatCents(centsFromDb(entry.originalAmount)) : null,
      fxRate: entry.fxRate != null ? String(entry.fxRate) : null,
      createdAt: entry.createdAt.toISOString(),
    };
  }
}

function emptySnapshot(customerId: string): WalletSnapshot {
  return { customerId, currency: BASE_CURRENCY, available: '0.00', reserved: '0.00', version: 0, exists: false };
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || value === '') return fallback;
  const number = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new BadRequestException('Paramètres de pagination invalides.');
  }
  return number;
}

function normalizeCursor(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  return normalizeUuid(value, 'cursor');
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2002';
}
