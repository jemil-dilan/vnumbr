import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import test from 'node:test';
import '../src/config/env.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';

function jobsService(): JobsService {
  const prisma = {
    order: { count: async () => 0, findMany: async () => [] },
    numberAssignment: { count: async () => 0 },
  } as unknown as PrismaService;
  const noop = {} as never;
  return new JobsService(prisma, noop, noop, noop, noop, noop, noop);
}

test('database_backup skips without BACKUP_DIR instead of failing', async () => {
  const previous = process.env.BACKUP_DIR;
  delete process.env.BACKUP_DIR;
  try {
    const run = await jobsService().runJob('database_backup', () => jobsService().databaseBackup());
    assert.equal(run.ok, true);
    assert.deepEqual(run.summary, { skipped: true, reason: 'BACKUP_DIR not configured' });
  } finally {
    if (previous !== undefined) process.env.BACKUP_DIR = previous;
  }
});

test('database_backup writes a dump file and prunes expired ones', async () => {
  // pg_dump is not installed everywhere — skip the execution path when the
  // binary is absent and only exercise the skip behaviour above.
  const { spawn } = await import('node:child_process');
  const hasPgDump = await new Promise<boolean>((resolve) => {
    const child = spawn('pg_dump', ['--version']);
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
  if (!hasPgDump) return;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'vnumber-backup-test-'));
  const previous = process.env.BACKUP_DIR;
  process.env.BACKUP_DIR = dir;
  process.env.BACKUP_RETENTION_DAYS = '1';
  try {
    // An expired dump that must be pruned by the run.
    const stale = path.join(dir, 'vnumber-2020-01-01T00-00-00-000Z.dump');
    const { writeFile, utimes } = await import('node:fs/promises');
    await writeFile(stale, 'stale');
    const old = new Date(Date.now() - 30 * 24 * 60 * 60_000);
    await utimes(stale, old, old);

    const run = await jobsService().runJob('database_backup', () => jobsService().databaseBackup());
    assert.equal(run.ok, true, run.error);
    const entries = await readdir(dir);
    assert.equal(entries.filter((e) => e.startsWith('vnumber-')).length, 1, 'exactly one dump remains');
    assert.ok(!entries.includes('vnumber-2020-01-01T00-00-00-000Z.dump'), 'stale dump pruned');
  } finally {
    process.env.BACKUP_DIR = previous;
    process.env.BACKUP_RETENTION_DAYS = '14';
    await rm(dir, { recursive: true, force: true });
  }
});
