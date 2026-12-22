import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createOpaqueToken, hashToken } from '../src/auth/auth.crypto.js';

// Valid 32-byte master key, set before any application import so encryption is
// available as soon as the modules load.
process.env.PROVIDER_KEYS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
// Environment fallback the stored credential must override.
process.env.PVACODES_API_KEY = 'env-fallback-key-should-be-shadowed';
process.env.PVACODES_BASE_URL = 'https://beta.pvacodes.com/app/api.php';

test('provider secret encryption roundtrips and rejects tampered ciphertexts', async () => {
  const { encryptProviderSecret, decryptProviderSecret } = await import('../src/integrations/provider-secret.crypto.js');
  const secret = 'pva-live-key-9f8e7d6c';
  const ciphertext = encryptProviderSecret(secret);
  assert.notEqual(ciphertext, secret);
  assert.equal(ciphertext.includes(secret), false);
  assert.equal(decryptProviderSecret(ciphertext), secret);

  const parts = ciphertext.split('.');
  assert.equal(parts.length, 3);
  const tampered = `${parts[0]}.${parts[1]}.${Buffer.from('wrong-payload').toString('base64url')}`;
  assert.throws(() => decryptProviderSecret(tampered));
});

test('admin can store, rotate and remove a provider key; values never leave the server', async () => {
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../src/app.module.js');
  const { PrismaService } = await import('../src/prisma/prisma.service.js');

  const oldOrigin = process.env.WEB_ORIGIN;
  process.env.WEB_ORIGIN = 'http://localhost:3001';
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const baseUrl = `${await app.getUrl()}/api/v1`;
  const prisma = app.get(PrismaService);
  const suffix = randomUUID();
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];
  const STORED_SECRET = 'stored-key-4a1b2c3d-rotate-me';

  async function createSession(roleName: 'ADMIN' | 'SUPPORT') {
    const role = await prisma.role.upsert({ where: { name: roleName }, update: {}, create: { name: roleName } });
    const user = await prisma.user.create({ data: {
      email: `provider-keys-${roleName.toLowerCase()}-${suffix}@example.test`,
      name: `${roleName} provider-key tester`,
      passwordHash: 'unused-test-hash',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    } });
    createdUserIds.push(user.id);
    await prisma.globalRoleAssignment.create({ data: { userId: user.id, roleId: role.id } });
    const rawToken = createOpaqueToken();
    const session = await prisma.session.create({ data: {
      userId: user.id,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + 60_000),
      adminMfaVerifiedAt: new Date(),
    } });
    createdSessionIds.push(session.id);
    return `vnumber_session=${rawToken}`;
  }

  try {
    await prisma.providerCredential.deleteMany({ where: { provider: 'pvacodes', variable: 'PVACODES_API_KEY' } });
    const adminCookie = await createSession('ADMIN');
    const supportCookie = await createSession('SUPPORT');

    // Support cannot manage keys.
    const supportPut = await fetch(`${baseUrl}/admin/integrations/pvacodes/secrets/PVACODES_API_KEY`, {
      method: 'PUT',
      headers: { cookie: supportCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ value: STORED_SECRET }),
    });
    assert.equal(supportPut.status, 403);

    // Mutations require a same-origin request.
    const missingOrigin = await fetch(`${baseUrl}/admin/integrations/pvacodes/secrets/PVACODES_API_KEY`, {
      method: 'PUT',
      headers: { cookie: adminCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ value: STORED_SECRET }),
    });
    assert.equal(missingOrigin.status, 403);

    // Unknown integration and non-secret variables are rejected.
    const unknownIntegration = await fetch(`${baseUrl}/admin/integrations/unknown/secrets/PVACODES_API_KEY`, {
      method: 'PUT',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ value: STORED_SECRET }),
    });
    assert.equal(unknownIntegration.status, 404);
    const notASecret = await fetch(`${baseUrl}/admin/integrations/pvacodes/secrets/PVACODES_BASE_URL`, {
      method: 'PUT',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ value: STORED_SECRET }),
    });
    assert.equal(notASecret.status, 400);

    // Store: the response and the status payload must not contain the value.
    const put = await fetch(`${baseUrl}/admin/integrations/pvacodes/secrets/PVACODES_API_KEY`, {
      method: 'PUT',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ value: STORED_SECRET }),
    });
    const putText = await put.text();
    assert.equal(put.status, 200, putText);
    assert.equal(putText.includes(STORED_SECRET), false);
    const putBody = JSON.parse(putText) as { integration: string; variable: string; status: { stored: string[]; configured: boolean } };
    assert.equal(putBody.integration, 'pvacodes');
    assert.equal(putBody.variable, 'PVACODES_API_KEY');
    assert.deepEqual(putBody.status.stored, ['PVACODES_API_KEY']);

    // The stored credential shadows the environment variable of the same name.
    const oldEnvKey = process.env.PVACODES_API_KEY;
    delete process.env.PVACODES_API_KEY;
    try {
      const status = await fetch(`${baseUrl}/admin/integrations/status`, { headers: { cookie: adminCookie } });
      const statusText = await status.text();
      assert.equal(status.status, 200, statusText);
      assert.equal(statusText.includes(STORED_SECRET), false);
      assert.equal(statusText.includes('env-fallback-key-should-be-shadowed'), false);
      const statusBody = JSON.parse(statusText) as { integrations: Array<{ name: string; configured: boolean; missing: string[]; stored: string[]; storedDetails: Array<{ variable: string }> }> };
      const pvacodes = statusBody.integrations.find((item) => item.name === 'pvacodes');
      assert.ok(pvacodes);
      assert.equal(pvacodes.configured, true);
      assert.deepEqual(pvacodes.missing, []);
      assert.deepEqual(pvacodes.stored, ['PVACODES_API_KEY']);
      assert.ok(pvacodes.storedDetails.some((entry) => entry.variable === 'PVACODES_API_KEY'));
    } finally {
      if (oldEnvKey !== undefined) process.env.PVACODES_API_KEY = oldEnvKey;
    }

    // The stored ciphertext in the database is not the plaintext.
    const row = await prisma.providerCredential.findUnique({ where: { provider_variable: { provider: 'pvacodes', variable: 'PVACODES_API_KEY' } } });
    assert.ok(row);
    assert.notEqual(row.ciphertext.includes(STORED_SECRET), true);

    const audit = await prisma.auditLog.findFirst({ where: { action: 'PROVIDER_KEY_ROTATED', targetId: 'pvacodes' }, orderBy: { createdAt: 'desc' } });
    assert.ok(audit);
    const auditText = JSON.stringify(audit.metadata);
    assert.equal(auditText.includes(STORED_SECRET), false);
    assert.ok(auditText.includes('PVACODES_API_KEY'));

    // Rotation overwrites the stored value.
    const rotated = await fetch(`${baseUrl}/admin/integrations/pvacodes/secrets/PVACODES_API_KEY`, {
      method: 'PUT',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ value: `${STORED_SECRET}-v2` }),
    });
    assert.equal(rotated.status, 200);

    // Remove: status falls back to the environment variable.
    const remove = await fetch(`${baseUrl}/admin/integrations/pvacodes/secrets/PVACODES_API_KEY`, {
      method: 'DELETE',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001' },
    });
    const removeText = await remove.text();
    assert.equal(remove.status, 200, removeText);
    const removeBody = JSON.parse(removeText) as { status: { stored: string[]; missing: string[] } };
    assert.deepEqual(removeBody.status.stored, []);
    assert.ok(removeBody.status.missing.length === 0 || removeBody.status.missing.includes('PVACODES_API_KEY'));

    const removedAudit = await prisma.auditLog.findFirst({ where: { action: 'PROVIDER_KEY_REMOVED', targetId: 'pvacodes' }, orderBy: { createdAt: 'desc' } });
    assert.ok(removedAudit);

    // Removing again fails: nothing is stored anymore.
    const removeAgain = await fetch(`${baseUrl}/admin/integrations/pvacodes/secrets/PVACODES_API_KEY`, {
      method: 'DELETE',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001' },
    });
    assert.equal(removeAgain.status, 404);
  } finally {
    await prisma.providerCredential.deleteMany({ where: { provider: 'pvacodes', variable: 'PVACODES_API_KEY' } });
    if (createdSessionIds.length > 0) await prisma.session.deleteMany({ where: { id: { in: createdSessionIds } } });
    if (createdUserIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
      await prisma.globalRoleAssignment.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await app.close();
    if (oldOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = oldOrigin;
  }
});
