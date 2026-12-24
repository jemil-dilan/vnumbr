import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { formatCents } from '../src/wallet/money.js';
import { WalletService } from '../src/wallet/wallet.service.js';
import { createMockFxService } from './helpers/mock-fx.js';

const prisma = new PrismaService();
const service = new WalletService(prisma, createMockFxService());

after(async () => { await prisma.$disconnect(); });

async function createCustomer(label: string): Promise<string> {
  return (await prisma.customer.create({ data: { name: `${label} ${randomUUID()}` } })).id;
}

async function cleanup(customerId: string): Promise<void> {
  const wallets = await prisma.wallet.findMany({ where: { customerId }, select: { id: true } });
  if (wallets.length) {
    await prisma.walletLedger.deleteMany({ where: { walletId: { in: wallets.map((wallet) => wallet.id) } } });
    await prisma.wallet.deleteMany({ where: { customerId } });
  }
  await prisma.customer.deleteMany({ where: { id: customerId } });
}

const isConflict = (error: unknown) => error instanceof ConflictException;
const isBadRequest = (error: unknown) => error instanceof BadRequestException;

test('wallet movements are exact, ordered and idempotent', async () => {
  const customerId = await createCustomer('Wallet sequence');
  try {
    const topUp = await service.topUp({
      customerId, currency: 'EUR', amount: '100.00', idempotencyKey: `top-up-${customerId}`,
    });
    assert.equal(topUp.idempotent, false);
    assert.deepEqual(topUp.wallet, {
      customerId, currency: 'EUR', available: '100.00', reserved: '0.00', version: 1, exists: true,
    });
    assert.equal(topUp.entry.type, 'TOP_UP');
    assert.equal(topUp.entry.currency, 'EUR');

    const replay = await service.topUp({
      customerId, currency: 'EUR', amount: '100.00', idempotencyKey: `top-up-${customerId}`,
    });
    assert.equal(replay.idempotent, true);
    assert.equal(replay.wallet.available, '100.00');
    assert.equal(replay.wallet.version, 1);

    const reserve = await service.reserve({
      customerId, currency: 'EUR', amount: '30.00', idempotencyKey: `reserve-${customerId}`,
    });
    assert.deepEqual(
      [reserve.wallet.available, reserve.wallet.reserved, reserve.wallet.version],
      ['70.00', '30.00', 2],
    );

    const capture = await service.capture({
      customerId, currency: 'EUR', amount: '20.00', idempotencyKey: `capture-${customerId}`,
    });
    assert.deepEqual(
      [capture.wallet.available, capture.wallet.reserved, capture.wallet.version],
      ['70.00', '10.00', 3],
    );

    const release = await service.release({
      customerId, currency: 'EUR', amount: '10.00', idempotencyKey: `release-${customerId}`,
    });
    assert.deepEqual(
      [release.wallet.available, release.wallet.reserved, release.wallet.version],
      ['80.00', '0.00', 4],
    );

    const refund = await service.refund({
      customerId, currency: 'EUR', amount: '20.00', idempotencyKey: `refund-${customerId}`,
    });
    assert.deepEqual(
      [refund.wallet.available, refund.wallet.reserved, refund.wallet.version],
      ['100.00', '0.00', 5],
    );

    const credit = await service.adjust({
      customerId, currency: 'EUR', amount: '5.00', idempotencyKey: `adjust-credit-${customerId}`,
      direction: 'CREDIT', reason: 'Goodwill credit',
    });
    assert.deepEqual([credit.wallet.available, credit.wallet.version], ['105.00', 6]);
    assert.equal(credit.entry.referenceType, 'ADJUSTMENT_CREDIT');

    const debit = await service.adjust({
      customerId, currency: 'EUR', amount: '5.00', idempotencyKey: `adjust-debit-${customerId}`,
      direction: 'DEBIT', reason: 'Correction',
    });
    assert.deepEqual([debit.wallet.available, debit.wallet.version], ['100.00', 7]);

    const wallet = await service.getWallet(customerId);
    assert.deepEqual(wallet.wallet, {
      customerId, currency: 'EUR', available: '100.00', reserved: '0.00', version: 7, exists: true,
    });

    const reconciliation = await service.reconcile(customerId);
    assert.equal(reconciliation.consistent, true);
    assert.equal(reconciliation.ledgerAvailable, '100.00');
    assert.equal(reconciliation.ledgerReserved, '0.00');

    const ledger = await service.getLedger(customerId, { limit: 50 });
    assert.equal(ledger.items.length, 7);
    assert.equal(ledger.items[0]?.type, 'ADJUSTMENT');
    assert.equal(ledger.items[0]?.referenceType, 'ADJUSTMENT_DEBIT');
  } finally {
    await cleanup(customerId);
  }
});

test('insufficient, invalid and mismatched movements fail closed without side effects', async () => {
  const customerId = await createCustomer('Wallet failures');
  const key = `top-up-failure-${customerId}`;
  try {
    await service.topUp({ customerId, currency: 'EUR', amount: '100.00', idempotencyKey: key });

    await assert.rejects(
      service.reserve({ customerId, currency: 'EUR', amount: '200.00', idempotencyKey: `over-reserve-${customerId}` }),
      isConflict,
    );
    await assert.rejects(
      service.capture({ customerId, currency: 'EUR', amount: '1.00', idempotencyKey: `over-capture-${customerId}` }),
      isConflict,
    );
    await assert.rejects(
      service.release({ customerId, currency: 'EUR', amount: '1.00', idempotencyKey: `over-release-${customerId}` }),
      isConflict,
    );
    await assert.rejects(
      service.adjust({
        customerId, currency: 'EUR', amount: '200.00', idempotencyKey: `over-debit-${customerId}`,
        direction: 'DEBIT', reason: 'Too much',
      }),
      isConflict,
    );

    for (const amount of ['0', '0.00', '-1.00', '1.001', 'abc', '1e3', '10000000000.00']) {
      await assert.rejects(
        service.topUp({ customerId, currency: 'EUR', amount, idempotencyKey: `bad-${amount}-${customerId}` }),
        isBadRequest,
      );
    }
    await assert.rejects(
      service.topUp({ customerId, currency: 'GBP', amount: '1.00', idempotencyKey: `bad-currency-${customerId}` }),
      isBadRequest,
    );
    await assert.rejects(
      service.topUp({ customerId, currency: 'EUR', amount: '1.00', idempotencyKey: 'short' }),
      isBadRequest,
    );

    await assert.rejects(
      service.topUp({ customerId, currency: 'EUR', amount: '101.00', idempotencyKey: key }),
      isConflict,
    );
    await assert.rejects(
      service.reserve({ customerId, currency: 'EUR', amount: '100.00', idempotencyKey: key }),
      isConflict,
    );
    await assert.rejects(
      service.topUp({ customerId, currency: 'USD', amount: '100.00', idempotencyKey: key }),
      isConflict,
    );
    await assert.rejects(
      service.topUp({
        customerId, currency: 'EUR', amount: '100.00', idempotencyKey: key,
        referenceType: 'PAYMENT', referenceId: 'other',
      }),
      isConflict,
    );

    const wallet = await service.getWallet(customerId);
    assert.deepEqual([wallet.wallet.available, wallet.wallet.reserved, wallet.wallet.version], ['100.00', '0.00', 1]);
    const ledger = await service.getLedger(customerId, { limit: 50 });
    assert.equal(ledger.items.length, 1);
    const reconciliation = await service.reconcile(customerId);
    assert.equal(reconciliation.consistent, true);
  } finally {
    await cleanup(customerId);
  }
});

test('wallet balance can be requested in the order currency', async () => {
  const customerId = await createCustomer('Wallet order currency');
  try {
    await service.topUp({ customerId, currency: 'EUR', amount: '100.00', idempotencyKey: `order-currency-${customerId}` });
    await service.reserve({ customerId, currency: 'EUR', amount: '25.00', idempotencyKey: `order-currency-reserve-${customerId}` });

    const eur = await service.getWallet(customerId, 'EUR');
    assert.equal(eur.displayCurrency, 'EUR');
    assert.equal(eur.displayAvailable, '75.00');
    assert.equal(eur.displayReserved, '25.00');

    const usd = await service.getWallet(customerId, 'USD');
    assert.equal(usd.displayCurrency, 'USD');
    assert.equal(usd.wallet.currency, 'EUR');
    assert.equal(usd.displayAvailable, '81.00');
    assert.equal(usd.displayReserved, '27.00');

    await assert.rejects(() => service.getWallet(customerId, 'BTC'), isBadRequest);
  } finally {
    await cleanup(customerId);
  }
});

test('foreign currency top-ups are converted to EUR in a single wallet', async () => {
  const customerId = await createCustomer('Wallet currencies');
  try {
    await service.topUp({ customerId, currency: 'EUR', amount: '25.00', idempotencyKey: `eur-${customerId}` });
    // USD top-up gets converted to EUR (rate: 1 EUR = 1.08 USD, so 10 USD = ~9.26 EUR)
    await service.topUp({ customerId, currency: 'USD', amount: '10.00', idempotencyKey: `usd-${customerId}` });
    await service.reserve({ customerId, currency: 'EUR', amount: '5.00', idempotencyKey: `eur-reserve-${customerId}` });

    // Single EUR wallet
    const wallet = await service.getWallet(customerId);
    assert.equal(wallet.wallet.currency, 'EUR');
    // 25 EUR + (10 USD / 1.08) - 5 EUR reserved = ~29.26 EUR available, 5 EUR reserved
    const available = Number(wallet.wallet.available);
    const reserved = Number(wallet.wallet.reserved);
    assert.ok(available > 29 && available < 30, `Expected ~29.26 EUR available, got ${available}`);
    assert.equal(reserved, 5.00);

    // listWallets returns single EUR wallet
    const wallets = await service.listWallets(customerId);
    assert.deepEqual(wallets.wallets.map((w) => w.currency), ['EUR']);
    assert.equal(wallets.wallets[0].exists, true);

    // Ledger has all entries in EUR
    const ledger = await service.getLedger(customerId, {});
    assert.equal(ledger.items.length, 3);
    assert.ok(ledger.items.every((entry) => entry.currency === 'EUR'));

    // The USD top-up entry should have original currency metadata
    const usdEntry = ledger.items.find((e) => e.originalCurrency === 'USD');
    assert.ok(usdEntry, 'Expected a ledger entry with originalCurrency=USD');
    assert.equal(usdEntry.originalAmount, '10.00');
    assert.ok(usdEntry.fxRate, 'Expected fxRate to be set');

    const reconciliation = await service.reconcile(customerId);
    assert.equal(reconciliation.consistent, true);
  } finally {
    await cleanup(customerId);
  }
});

test('a random movement sequence never goes negative and always reconciles', async () => {
  const customerId = await createCustomer('Wallet property');
  try {
    await service.topUp({ customerId, currency: 'EUR', amount: '50.00', idempotencyKey: `seed-${customerId}` });
    let available = 5_000n;
    let reserved = 0n;
    let seed = 42;
    const next = () => {
      seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return seed / 4_294_967_296;
    };

    for (let index = 0; index < 120; index += 1) {
      const amount = BigInt(1 + Math.floor(next() * 10)) * 100n;
      const operation = Math.floor(next() * 6);
      const idempotencyKey = `random-${index}-${customerId}`;
      if (operation === 0) {
        await service.topUp({ customerId, currency: 'EUR', amount: formatCents(amount), idempotencyKey });
        available += amount;
      } else if (operation === 1 && available >= amount) {
        await service.reserve({ customerId, currency: 'EUR', amount: formatCents(amount), idempotencyKey });
        available -= amount;
        reserved += amount;
      } else if (operation === 2 && reserved >= amount) {
        await service.capture({ customerId, currency: 'EUR', amount: formatCents(amount), idempotencyKey });
        reserved -= amount;
      } else if (operation === 3 && reserved >= amount) {
        await service.release({ customerId, currency: 'EUR', amount: formatCents(amount), idempotencyKey });
        reserved -= amount;
        available += amount;
      } else if (operation === 4) {
        await service.adjust({
          customerId, currency: 'EUR', amount: formatCents(amount), idempotencyKey,
          direction: 'CREDIT', reason: 'Random credit',
        });
        available += amount;
      } else if (available >= amount) {
        await service.adjust({
          customerId, currency: 'EUR', amount: formatCents(amount), idempotencyKey,
          direction: 'DEBIT', reason: 'Random debit',
        });
        available -= amount;
      }

      const snapshot = await service.getWallet(customerId);
      assert.equal(snapshot.wallet.available, formatCents(available));
      assert.equal(snapshot.wallet.reserved, formatCents(reserved));
      assert.ok(BigInt(snapshot.wallet.available.replace('.', '')) >= 0n);
      assert.ok(BigInt(snapshot.wallet.reserved.replace('.', '')) >= 0n);
    }

    const reconciliation = await service.reconcile(customerId);
    assert.equal(reconciliation.consistent, true);
    assert.equal(reconciliation.ledgerAvailable, formatCents(available));
    assert.equal(reconciliation.ledgerReserved, formatCents(reserved));
  } finally {
    await cleanup(customerId);
  }
});

test('ledger pagination is stable, filtered and rejects bad cursors', async () => {
  const customerId = await createCustomer('Wallet pagination');
  try {
    for (let index = 0; index < 5; index += 1) {
      await service.topUp({
        customerId, currency: 'EUR', amount: `${index + 1}.00`, idempotencyKey: `page-${index}-${customerId}`,
      });
    }

    const first = await service.getLedger(customerId, { limit: 2 });
    assert.equal(first.items.length, 2);
    assert.ok(first.nextCursor);
    const second = await service.getLedger(customerId, { limit: 2, cursor: first.nextCursor });
    assert.equal(second.items.length, 2);
    const third = await service.getLedger(customerId, { limit: 2, cursor: second.nextCursor });
    assert.equal(third.items.length, 1);
    assert.equal(third.nextCursor, null);
    const ids = new Set([...first.items, ...second.items, ...third.items].map((entry) => entry.id));
    assert.equal(ids.size, 5);

    // All entries are in the single EUR ledger (D-019)
    assert.ok([...first.items, ...second.items, ...third.items].every((e) => e.currency === 'EUR'));

    await assert.rejects(service.getLedger(customerId, { limit: 0 }), isBadRequest);
    await assert.rejects(service.getLedger(customerId, { limit: 101 }), isBadRequest);
    await assert.rejects(service.getLedger(customerId, { cursor: 'not-a-uuid' }), isBadRequest);
  } finally {
    await cleanup(customerId);
  }
});
