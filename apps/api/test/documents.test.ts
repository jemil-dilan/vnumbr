import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { LocalStorageAdapter } from '../src/integrations/mock/local-storage.adapter.js';
import { DocumentsService, MAX_DOCUMENT_BYTES } from '../src/documents/documents.service.js';
import { KycService } from '../src/documents/kyc.service.js';
import { decryptDocument } from '../src/documents/document.crypto.js';
import type { AuthContext } from '../src/auth/auth.types.js';

// Test-only key (32 bytes, Base64). Never a production secret.
process.env.DOCUMENT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

const prisma = new PrismaService();
after(async () => { await prisma.$disconnect(); });

const storageRoot = join(tmpdir(), 'vnumber-test-documents-' + randomUUID().slice(0, 8));
const storage = new LocalStorageAdapter(storageRoot);
const documents = new DocumentsService(prisma, storage);
const kyc = new KycService(prisma);

function auth(customerId: string, userId: string, globalRoles: string[] = []): AuthContext {
  return { userId, sessionId: randomUUID(), customerId, roles: [], globalRoles, transport: 'cookie' };
}

function pngFile(size = 1024): { mimetype: string; size: number; buffer: Buffer } {
  const marker = Buffer.from(`M5-06-PLAINTEXT-${randomUUID()}`);
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const filler = Buffer.alloc(Math.max(0, size - header.length - marker.length), 0x41);
  return { mimetype: 'image/png', size: header.length + marker.length + filler.length, buffer: Buffer.concat([header, marker, filler]) };
}

interface Fixture {
  customerId: string;
  userId: string;
  otherCustomerId: string;
  adminId: string;
  caseId: string;
}

async function createFixture(): Promise<Fixture> {
  const customer = await prisma.customer.create({ data: { name: `Docs ${randomUUID()}` } });
  const otherCustomer = await prisma.customer.create({ data: { name: `Other ${randomUUID()}` } });
  const user = await prisma.user.create({
    data: { email: `docs-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Docs Owner', status: 'ACTIVE' },
  });
  const admin = await prisma.user.create({
    data: { email: `reviewer-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Reviewer', status: 'ACTIVE' },
  });
  const verificationCase = await prisma.verificationCase.create({
    data: {
      customerId: customer.id,
      countryCode: 'FR',
      providerName: 'DIDWW',
      requiredDocumentTypes: ['IDENTITY', 'ADDRESS_PROOF'],
    },
  });
  return { customerId: customer.id, userId: user.id, otherCustomerId: otherCustomer.id, adminId: admin.id, caseId: verificationCase.id };
}

test('upload stores an encrypted PENDING document with checksum and audit trail', async () => {
  const fx = await createFixture();
  const file = pngFile();
  const result = await documents.upload(auth(fx.customerId, fx.userId), fx.caseId, 'IDENTITY', file, '203.0.113.9');

  assert.equal(result.document.status, 'PENDING');
  assert.equal(result.document.documentType, 'IDENTITY');
  assert.equal(result.caseStatus, 'PENDING');

  const row = await prisma.customerDocument.findUniqueOrThrow({ where: { id: result.document.id } });
  assert.equal(row.checksum?.length, 64);
  assert.equal(row.encryptionVersion, 1);
  assert.equal(row.caseId, fx.caseId);

  const stored = await storage.get(row.storageKey);
  const decrypted = decryptDocument(stored);
  assert.equal(decrypted.equals(file.buffer), true, 'stored bytes must decrypt to the original upload');
  assert.notEqual(Buffer.from(stored).toString('latin1').includes(file.buffer.toString('latin1')), true, 'stored bytes must not contain plaintext');

  const audit = await prisma.auditLog.findFirst({ where: { targetId: result.document.id, action: 'document.uploaded' } });
  assert.ok(audit, 'upload must be audited');
  await cleanupDocument(row.id, row.storageKey, fx.customerId);
});

test('upload logs never contain the plaintext document', async () => {
  const fx = await createFixture();
  const file = pngFile();
  const marker = file.buffer.toString('latin1').match(/M5-06-PLAINTEXT-[0-9a-f-]+/)?.[0];
  assert.ok(marker);

  /** Captures stdout/stderr for one operation; mirrors instant-code.test.ts. */
  const chunks: string[] = [];
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  const capture = (original: typeof process.stdout.write): typeof process.stdout.write => (
    function write(chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      if (typeof encodingOrCallback === 'function') return original(chunk, encodingOrCallback);
      return original(chunk, encodingOrCallback);
    }
  );
  process.stdout.write = capture(stdout);
  process.stderr.write = capture(stderr as typeof process.stdout.write);
  try {
    const result = await documents.upload(auth(fx.customerId, fx.userId), fx.caseId, 'IDENTITY', file, undefined);
    await documents.downloadForCustomer(auth(fx.customerId, fx.userId), result.document.id, undefined);
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
  assert.equal(chunks.join('\n').includes(marker), false, 'logs must never contain the document content');
});

test('upload rejects wrong type, duplicates, oversize, spoofed mime and foreign cases', async () => {
  const fx = await createFixture();
  const caller = auth(fx.customerId, fx.userId);
  const file = pngFile();

  await assert.rejects(
    () => documents.upload(caller, fx.caseId, 'PASSPORT_SCAN', file, undefined),
    /non requis/,
    'document type outside the checklist must be refused',
  );

  const first = await documents.upload(caller, fx.caseId, 'ADDRESS_PROOF', file, undefined);
  await assert.rejects(
    () => documents.upload(caller, fx.caseId, 'ADDRESS_PROOF', pngFile(), undefined),
    /déjà en cours de vérification/,
    'a second PENDING document of the same type must be refused',
  );
  await cleanupDocument(first.document.id);

  await assert.rejects(
    () => documents.upload(caller, fx.caseId, 'IDENTITY', { ...file, buffer: Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 0x50), size: MAX_DOCUMENT_BYTES + 1 }, undefined),
    /10 Mo/,
    'oversized upload must be refused',
  );

  await assert.rejects(
    () => documents.upload(caller, fx.caseId, 'IDENTITY', { ...file, mimetype: 'application/zip' }, undefined),
    /Format non accepté/,
    'undeclared mime type must be refused',
  );

  const textFile = { mimetype: 'application/pdf', size: 20, buffer: Buffer.from('this is not a pdf at all') };
  await assert.rejects(
    () => documents.upload(caller, fx.caseId, 'IDENTITY', textFile, undefined),
    /ne correspond pas au format/,
    'content that does not match the declared mime must be refused',
  );

  await assert.rejects(
    () => documents.upload(auth(fx.otherCustomerId, fx.userId), fx.caseId, 'IDENTITY', file, undefined),
    /introuvable/,
    'a case from another tenant must be a 404',
  );
});

test('download is owner-only and audited', async () => {
  const fx = await createFixture();
  const file = pngFile();
  const uploaded = await documents.upload(auth(fx.customerId, fx.userId), fx.caseId, 'IDENTITY', file, undefined);

  const downloaded = await documents.downloadForCustomer(auth(fx.customerId, fx.userId), uploaded.document.id, '198.51.100.4');
  assert.equal(downloaded.content.equals(file.buffer), true);
  assert.equal(downloaded.mimeType, 'image/png');

  await assert.rejects(
    () => documents.downloadForCustomer(auth(fx.otherCustomerId, fx.userId), uploaded.document.id, undefined),
    /introuvable/,
    'a document from another customer must be a 404, never a 403',
  );

  const audit = await prisma.auditLog.findFirst({ where: { targetId: uploaded.document.id, action: 'document.downloaded' } });
  assert.ok(audit, 'download must be audited');
  await cleanupDocument(uploaded.document.id);
});

test('admin approve completes the case; reject keeps it open for retry', async () => {
  const fx = await createFixture();
  const caller = auth(fx.customerId, fx.userId);
  const reviewer = auth(fx.customerId, fx.adminId, ['ADMIN']);
  const support = auth(fx.customerId, fx.adminId, ['SUPPORT']);

  const identity = await documents.upload(caller, fx.caseId, 'IDENTITY', pngFile(), undefined);
  const address = await documents.upload(caller, fx.caseId, 'ADDRESS_PROOF', pngFile(), undefined);

  await assert.rejects(
    () => documents.adminApprove(support, identity.document.id, undefined),
    /administrateurs/,
    'SUPPORT must not approve documents',
  );

  const approved = await documents.adminApprove(reviewer, identity.document.id, '203.0.113.30');
  assert.equal(approved.document.status, 'APPROVED');
  assert.equal(approved.caseStatus, 'PENDING', 'case stays open while a required type is missing');

  const second = await documents.adminApprove(reviewer, address.document.id, '203.0.113.30');
  assert.equal(second.caseStatus, 'APPROVED', 'case is approved once every required type has an approved document');

  const verificationCase = await prisma.verificationCase.findUniqueOrThrow({ where: { id: fx.caseId } });
  assert.equal(verificationCase.status, 'APPROVED');
  assert.equal(verificationCase.decidedById, fx.adminId);
  assert.ok(verificationCase.decidedAt);

  await assert.rejects(
    () => documents.adminApprove(reviewer, identity.document.id, undefined),
    /déjà approuvé/,
    'double approval must be refused',
  );
  await cleanupDocument(identity.document.id);
  await cleanupDocument(address.document.id);
});

test('reject requires a reason and the customer can retry', async () => {
  const fx = await createFixture();
  const caller = auth(fx.customerId, fx.userId);
  const reviewer = auth(fx.customerId, fx.adminId, ['ADMIN']);

  const identity = await documents.upload(caller, fx.caseId, 'IDENTITY', pngFile(), undefined);

  await assert.rejects(
    () => documents.adminReject(reviewer, identity.document.id, '  ', undefined),
    /motif de rejet est obligatoire/,
    'rejection without a reason must be refused',
  );

  const rejected = await documents.adminReject(reviewer, identity.document.id, 'Document illisible, merci de le rescanner.', '203.0.113.30');
  assert.equal(rejected.document.status, 'REJECTED');
  assert.equal(rejected.caseStatus, 'PENDING');

  const view = rejected.document.rejectionReason;
  assert.equal(view, 'Document illisible, merci de le rescanner.');

  const retry = await documents.upload(caller, fx.caseId, 'IDENTITY', pngFile(), undefined);
  assert.equal(retry.document.status, 'PENDING', 'a rejected document type can be uploaded again');
  await cleanupDocument(identity.document.id);
  await cleanupDocument(retry.document.id);
});

test('KYC gate: requirement only when the provider group requires registration', async () => {
  const suffix = randomUUID().slice(0, 8);
  const provider = await prisma.provider.create({ data: { name: `DIDWW-DOCS-${suffix}` } });
  const requiring = await prisma.providerNumber.create({
    data: {
      providerId: provider.id,
      providerNumberId: `did-${suffix}-1`,
      phoneE164: '+33600000001',
      countryCode: 'FR',
      providerType: 'MOBILE',
      capabilities: {},
      availability: 'AVAILABLE',
      registrationRequired: true,
      lastSyncedAt: new Date(),
    },
  });
  const exempt = await prisma.providerNumber.create({
    data: {
      providerId: provider.id,
      providerNumberId: `did-${suffix}-2`,
      phoneE164: '+33600000002',
      countryCode: 'FR',
      providerType: 'MOBILE',
      capabilities: {},
      availability: 'AVAILABLE',
      registrationRequired: false,
      lastSyncedAt: new Date(),
    },
  });

  const customer = await prisma.customer.create({ data: { name: `Gate ${suffix}` } });
  const user = await prisma.user.create({
    data: { email: `gate-${suffix}@example.test`, passwordHash: 'not-a-real-hash', name: 'Gate Owner', status: 'ACTIVE' },
  });

  assert.equal(await kyc.isSatisfied(customer.id, exempt.id), true, 'no KYC when the group does not require registration');
  assert.equal(await kyc.isSatisfied(customer.id, requiring.id), false, 'KYC blocks when no case exists');

  const requirements = await kyc.requirements(customer.id, exempt.id);
  assert.deepEqual({ required: requirements.required, hasCase: requirements.case !== null }, { required: false, hasCase: false });

  const probe = await kyc.requirements(customer.id, requiring.id);
  assert.deepEqual({ required: probe.required, hasCase: probe.case !== null }, { required: true, hasCase: false }, 'requirements must not create a case');

  const opened = await kyc.openCase(customer.id, requiring.id);
  assert.equal(opened.status, 'PENDING');
  assert.deepEqual(opened.requiredDocumentTypes, ['IDENTITY', 'ADDRESS_PROOF']);
  assert.equal(await kyc.isSatisfied(customer.id, requiring.id), false, 'an open case does not satisfy the gate');

  const reopened = await kyc.openCase(customer.id, requiring.id);
  assert.equal(reopened.id, opened.id, 'openCase is get-or-create, not a new case per call');

  await assert.rejects(
    () => kyc.openCase(customer.id, exempt.id),
    /Aucune vérification/,
    'no case may be opened for a group that does not require registration',
  );

  const identity = await documents.upload(auth(customer.id, user.id), opened.id, 'IDENTITY', pngFile(), undefined);
  const address = await documents.upload(auth(customer.id, user.id), opened.id, 'ADDRESS_PROOF', pngFile(), undefined);
  const reviewer = auth(customer.id, user.id, ['ADMIN']);
  await documents.adminApprove(reviewer, identity.document.id, undefined);
  await documents.adminApprove(reviewer, address.document.id, undefined);

  assert.equal(await kyc.isSatisfied(customer.id, requiring.id), true, 'an approved case satisfies the gate');
  assert.equal(await kyc.isSatisfied(customer.id, exempt.id), true);

  await prisma.customerDocument.deleteMany({ where: { customerId: customer.id } });
  await storage.delete(`documents/${customer.id}/${opened.id}/upload`).catch(() => undefined);
  await prisma.verificationCase.delete({ where: { id: opened.id } }).catch(() => undefined);
  await prisma.providerNumber.deleteMany({ where: { providerId: provider.id } });
  await prisma.provider.delete({ where: { id: provider.id } });
  await prisma.auditLog.deleteMany({ where: { customerId: customer.id } });
  await prisma.customer.delete({ where: { id: customer.id } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: { in: [user.id] } } });
});

async function cleanupDocument(documentId: string, storageKey?: string, customerId?: string): Promise<void> {
  const row = await prisma.customerDocument.findUnique({ where: { id: documentId } }).catch(() => null);
  if (row && storageKey) await storage.delete(row.storageKey).catch(() => undefined);
  await prisma.auditLog.deleteMany({ where: { targetType: 'CustomerDocument', targetId: documentId } });
  await prisma.customerDocument.delete({ where: { id: documentId } }).catch(() => undefined);
  if (customerId) {
    await prisma.auditLog.deleteMany({ where: { customerId } });
  }
}

after(async () => {
  await rm(storageRoot, { recursive: true, force: true }).catch(() => undefined);
});
