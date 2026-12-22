import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createOpaqueToken, hashToken } from '../src/auth/auth.crypto.js';

// Set realistic-looking secrets before the application configuration is imported,
// so the test proves that values never leave the server.
process.env.PVACODES_API_KEY = 'pvacodes-browser-leak-check';
process.env.PVACODES_BASE_URL = 'https://beta.pvacodes.com/app/api.php';
process.env.DIDWW_API_KEY = 'didww-browser-leak-check';

test('admin integration status and test endpoint expose names only', async () => {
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

  async function createSession(roleName: 'ADMIN' | 'SUPPORT') {
    const role = await prisma.role.upsert({ where: { name: roleName }, update: {}, create: { name: roleName } });
    const user = await prisma.user.create({ data: {
      email: `integrations-${roleName.toLowerCase()}-${suffix}@example.test`,
      name: `${roleName} integration tester`,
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
    const adminCookie = await createSession('ADMIN');
    const supportCookie = await createSession('SUPPORT');

    const status = await fetch(`${baseUrl}/admin/integrations/status`, { headers: { cookie: adminCookie } });
    const statusText = await status.text();
    assert.equal(status.status, 200, statusText);
    assert.equal(statusText.includes('pvacodes-browser-leak-check'), false);
    assert.equal(statusText.includes('didww-browser-leak-check'), false);
    assert.equal(statusText.includes(process.env.DATABASE_URL!), false);
    const body = JSON.parse(statusText) as {
      mode: string;
      salesEnabled: boolean;
      currencies: string[];
      integrations: Array<{ name: string; configured: boolean; missing: string[] }>;
      core: Array<{ name: string; configured: boolean }>;
    };
    assert.equal(body.mode, 'mock');
    assert.equal(body.salesEnabled, false);
    assert.deepEqual(body.currencies, ['EUR', 'XAF', 'USD']);
    const pvacodes = body.integrations.find((item) => item.name === 'pvacodes');
    assert.ok(pvacodes);
    assert.equal(pvacodes.configured, true);
    assert.deepEqual(pvacodes.missing, []);
    const didww = body.integrations.find((item) => item.name === 'didww');
    assert.ok(didww);
    assert.deepEqual(didww.missing, ['DIDWW_API_BASE_URL', 'DIDWW_AUTH_URL']);
    assert.ok(body.core.some((item) => item.name === 'MFA_ENCRYPTION_KEY'));

    const supportStatus = await fetch(`${baseUrl}/admin/integrations/status`, { headers: { cookie: supportCookie } });
    assert.equal(supportStatus.status, 200);

    const testAdmin = await fetch(`${baseUrl}/admin/integrations/pvacodes/test`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001' },
    });
    const testText = await testAdmin.text();
    assert.equal(testAdmin.status, 201, testText);
    assert.equal(testText.includes('pvacodes-browser-leak-check'), false);
    const testBody = JSON.parse(testText) as { status: string; mode: string; name: string };
    assert.equal(testBody.name, 'pvacodes');
    assert.equal(testBody.mode, 'mock');
    assert.equal(testBody.status, 'ok');

    const testSupport = await fetch(`${baseUrl}/admin/integrations/pvacodes/test`, {
      method: 'POST',
      headers: { cookie: supportCookie, origin: 'http://localhost:3001' },
    });
    assert.equal(testSupport.status, 403);

    const unknownIntegration = await fetch(`${baseUrl}/admin/integrations/unknown/test`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001' },
    });
    assert.equal(unknownIntegration.status, 404);

    const missingOrigin = await fetch(`${baseUrl}/admin/integrations/pvacodes/test`, {
      method: 'POST',
      headers: { cookie: adminCookie },
    });
    assert.equal(missingOrigin.status, 403);

    const audit = await prisma.auditLog.findFirst({ where: { action: 'INTEGRATION_TEST', targetId: 'pvacodes' }, orderBy: { createdAt: 'desc' } });
    assert.ok(audit);
    assert.equal(JSON.stringify(audit.metadata).includes('pvacodes-browser-leak-check'), false);
  } finally {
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
