import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { WalletService } from '../wallet/wallet.service.js';
import { formatCents, centsFromDb } from '../wallet/money.js';
import { InstantFulfillmentService } from '../fulfillment/instant-fulfillment.service.js';
import { RentalBillingService } from '../fulfillment/rental-billing.service.js';
import { RentalFulfillmentService } from '../fulfillment/rental-fulfillment.service.js';
import { InstantCodeService } from '../fulfillment/instant-code.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';

type JobName = 'expire_unpaid_orders' | 'instant_fulfillment' | 'rental_fulfillment' | 'rental_billing' | 'purge_instant_codes' | 'email_outbox' | 'reconcile' | 'database_backup';
type JobRun = { job: JobName; startedAt: string; finishedAt: string; ok: boolean; summary: Record<string, unknown>; error?: string };

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = new Set<JobName>();
  private lastRuns: Record<JobName, JobRun | null> = {
    expire_unpaid_orders: null,
    instant_fulfillment: null,
    rental_fulfillment: null,
    rental_billing: null,
    purge_instant_codes: null,
    email_outbox: null,
    reconcile: null,
    database_backup: null,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly fulfillment: InstantFulfillmentService,
    private readonly rentalFulfillment: RentalFulfillmentService,
    private readonly rentalBilling: RentalBillingService,
    private readonly codes: InstantCodeService,
    private readonly emails: EmailOutboxService,
  ) {}

  onModuleInit() {
    // Tests boot the app repeatedly against a shared database; a background
    // sweep would race their fixtures. Jobs stay callable through the service.
    const disabled = process.env.DISABLE_BACKGROUND_JOBS === 'true' || process.env.NODE_ENV === 'test';
    if (disabled) return;
    // Run shortly after boot, then periodically. Idempotent.
    this.timer = setInterval(() => { void this.runAll('interval'); }, 60_000);
    setTimeout(() => { void this.runAll('startup'); }, 5_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  status() {
    return { now: new Date().toISOString(), running: Array.from(this.running), lastRuns: this.lastRuns };
  }

  async runAll(trigger: 'manual' | 'interval' | 'startup' = 'manual') {
    const a = await this.runJob('expire_unpaid_orders', () => this.expireUnpaidOrders());
    const b = await this.runJob('instant_fulfillment', () => this.fulfillment.sweep());
    const c = await this.runJob('rental_fulfillment', () => this.rentalFulfillment.sweep());
    const d = await this.runJob('rental_billing', () => this.rentalBilling.sweep());
    const e = await this.runJob('purge_instant_codes', () => this.codes.purgeExpiredCodes());
    const f = await this.runJob('email_outbox', async () => ({ ...(await this.emails.deliverDue()) }));
    const g = await this.runJob('reconcile', () => this.reconcile());
    const h = await this.runJob('database_backup', () => this.databaseBackup());
    this.logger.log({ message: 'jobs.runAll', trigger, expire: a.summary, fulfillment: b.summary, rental: c.summary, billing: d.summary, purge: e.summary, emails: f.summary, reconcile: g.summary, backup: h.summary });
    return { trigger, results: [a, b, c, d, e, f, g, h], status: this.status() };
  }

  async runJob(job: JobName, fn: () => Promise<Record<string, unknown>>): Promise<JobRun> {
    if (this.running.has(job)) {
      return { job, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), ok: false, summary: { skipped: true, reason: 'already_running' } };
    }
    this.running.add(job);
    const startedAt = new Date().toISOString();
    try {
      const summary = await fn();
      const run = { job, startedAt, finishedAt: new Date().toISOString(), ok: true, summary };
      this.lastRuns[job] = run;
      this.logger.log({ message: 'job.ok', ...run });
      return run;
    } catch (error) {
      const run = { job, startedAt, finishedAt: new Date().toISOString(), ok: false, summary: {}, error: error instanceof Error ? error.message : String(error) };
      this.lastRuns[job] = run;
      this.logger.error({ message: 'job.failed', ...run });
      return run;
    } finally {
      this.running.delete(job);
    }
  }

  async expireUnpaidOrders(): Promise<Record<string, unknown>> {
    const now = new Date();
    const candidates = await this.prisma.order.findMany({
      where: { status: 'AWAITING_PAYMENT', expiresAt: { lte: now } },
      include: { items: true },
      take: 100,
      orderBy: { expiresAt: 'asc' },
    });
    let expired = 0;
    let released = 0;
    let skipped = 0;
    for (const order of candidates) {
      try {
        const result = await this.prisma.$transaction(async (tx) => {
          const fresh = await tx.order.findUnique({ where: { id: order.id } });
          if (!fresh || fresh.status !== 'AWAITING_PAYMENT') return 'skipped';
          if (!fresh.expiresAt || fresh.expiresAt.getTime() > Date.now()) return 'skipped';

          const total = formatCents(centsFromDb(fresh.total));
          // Release reserved wallet funds (idempotent by key).
          await this.wallet.release({
            customerId: fresh.customerId,
            currency: fresh.currency,
            amount: total,
            idempotencyKey: `job-expire-release:${fresh.id}`,
            referenceType: 'ORDER',
            referenceId: fresh.id,
          });

          await tx.order.update({ where: { id: fresh.id }, data: { status: 'EXPIRED' } });
          await tx.orderEvent.create({ data: { orderId: fresh.id, fromStatus: 'AWAITING_PAYMENT', toStatus: 'EXPIRED', detail: { reason: 'JOB_EXPIRED_UNPAID' } as any } });

          // Release rental assignment / provider number if present.
          const rental = await tx.rentalSubscription.findFirst({ where: { orderId: fresh.id } });
          if (rental) {
            await tx.rentalSubscription.updateMany({ where: { id: rental.id, status: 'PENDING_PAYMENT' }, data: { status: 'CANCELLED' } });
            const assignment = await tx.numberAssignment.findUnique({ where: { id: rental.assignmentId } });
            if (assignment && ['RESERVED','PENDING_PAYMENT','PENDING_DOCUMENTATION'].includes(assignment.status)) {
              await tx.numberAssignment.update({ where: { id: assignment.id }, data: { status: 'RELEASED', releasedAt: new Date() } });
              await tx.phoneNumber.updateMany({ where: { id: assignment.phoneNumberId, status: { in: ['RESERVED','PENDING_PAYMENT','PENDING_DOCUMENTATION'] } }, data: { status: 'RELEASED' } });
              const phone = await tx.phoneNumber.findUnique({ where: { id: assignment.phoneNumberId } });
              if (phone?.providerNumberId) {
                await tx.providerNumber.updateMany({ where: { id: phone.providerNumberId, availability: 'UNAVAILABLE' }, data: { availability: 'AVAILABLE' } });
              }
            }
          }

          return 'expired';
        });
        if (result === 'expired') { expired++; released++; }
        else skipped++;
      } catch (error) {
        this.logger.warn({ message: 'job.expire.order_failed', orderId: order.id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return { candidates: candidates.length, expired, released, skipped, at: now.toISOString() };
  }

  async reconcile(): Promise<Record<string, unknown>> {
    const now = new Date();
    // Mismatches: AWAITING_PAYMENT past expiry (should have been expired)
    const overdueAwaiting = await this.prisma.order.count({ where: { status: 'AWAITING_PAYMENT', expiresAt: { lt: now } } });
    // RESERVED assignments past reservation expiry
    const staleReservations = await this.prisma.numberAssignment.count({ where: { status: 'RESERVED', reservationExpiresAt: { lt: now } } });
    // PAID orders older than 15min without fulfilled/failed (signal only)
    const stalePaid = await this.prisma.order.count({ where: { status: 'PAID', paidAt: { lt: new Date(now.getTime() - 15 * 60_000) } } });

    if (overdueAwaiting > 0 || staleReservations > 0) {
      this.logger.warn({ message: 'job.reconcile.mismatch', overdueAwaiting, staleReservations, stalePaid });
    } else {
      this.logger.log({ message: 'job.reconcile.ok', overdueAwaiting, staleReservations, stalePaid });
    }

    return { overdueAwaiting, staleReservations, stalePaid, at: now.toISOString(), ok: overdueAwaiting === 0 && staleReservations === 0 };
  }

  /**
   * M6-10: nightly database dump. Runs `pg_dump` against DATABASE_URL and
   * writes a timestamped file into BACKUP_DIR, pruning dumps older than
   * BACKUP_RETENTION_DAYS (default 14). Skipped (with an explicit summary,
   * never an error) when BACKUP_DIR is not configured, which is the case in
   * development and tests. The restore procedure lives in
   * `docs/RESTORE_RUNBOOK.md`; run it at least once before go-live (M6-11).
   */
  async databaseBackup(): Promise<Record<string, unknown>> {
    const backupDir = process.env.BACKUP_DIR?.trim();
    if (!backupDir) return { skipped: true, reason: 'BACKUP_DIR not configured' };
    const databaseUrl = process.env.DATABASE_URL?.trim();
    if (!databaseUrl) throw new Error('DATABASE_URL is required for the backup job.');
    const retentionDays = Math.max(Number(process.env.BACKUP_RETENTION_DAYS) || 14, 1);

    const { mkdtemp, mkdir, readdir, rm, stat, rename } = await import('node:fs/promises');
    const { spawn } = await import('node:child_process');
    const path = await import('node:path');
    const os = await import('node:os');

    await mkdir(backupDir, { recursive: true });
    const staging = await mkdtemp(path.join(os.tmpdir(), 'vnumber-backup-'));
    const stagedFile = path.join(staging, 'dump');
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn('pg_dump', ['--file', stagedFile, '--no-owner', '--no-privileges', databaseUrl], {
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump exited with ${code}${stderr ? `: ${stderr.slice(0, 300)}` : ''}`))));
      });

      // Never embed a timestamp in the database URL; build the name locally.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const finalFile = path.join(backupDir, `vnumber-${stamp}.dump`);
      await rename(stagedFile, finalFile);
      const { size } = await stat(finalFile);

      let pruned = 0;
      const cutoff = Date.now() - retentionDays * 24 * 60 * 60_000;
      for (const entry of await readdir(backupDir)) {
        if (!entry.startsWith('vnumber-') || !entry.endsWith('.dump')) continue;
        const full = path.join(backupDir, entry);
        const info = await stat(full);
        if (info.mtimeMs < cutoff) { await rm(full); pruned += 1; }
      }
      this.logger.log({ message: 'job.backup.ok', file: path.basename(finalFile), sizeBytes: size, pruned });
      return { file: path.basename(finalFile), sizeBytes: size, pruned, retentionDays };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
}
