import { PrismaService } from '../src/prisma/prisma.service.js';

const [emailInput, roleInput = 'SUPER_ADMIN'] = process.argv.slice(2);
const email = emailInput?.trim().toLowerCase();
const roleName = roleInput.trim().toUpperCase();
const allowedRoles = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !allowedRoles.has(roleName)) {
  console.error('Usage: npm run admin:grant -- <email-vérifié> [SUPER_ADMIN|ADMIN|SUPPORT]');
  process.exitCode = 2;
} else {
  const prisma = new PrismaService();
  let granted = false;
  try {
    await prisma.$connect();
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, status: true, emailVerifiedAt: true } });
    if (!user || user.status !== 'ACTIVE' || !user.emailVerifiedAt) {
      throw new Error('Le compte doit exister, être actif et avoir une adresse e-mail vérifiée.');
    }
    await prisma.$transaction(async (tx) => {
      const role = await tx.role.upsert({ where: { name: roleName }, update: {}, create: { name: roleName } });
      const result = await tx.globalRoleAssignment.createMany({
        data: [{ userId: user.id, roleId: role.id }],
        skipDuplicates: true,
      });
      granted = result.count === 1;
      if (result.count) {
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: 'ADMIN_ROLE_GRANTED_BOOTSTRAP',
            targetType: 'USER',
            targetId: user.id,
            metadata: { role: roleName, provisionedBy: 'operator_cli' },
          },
        });
      }
    });
    console.log(`${roleName} ${email} ${granted ? 'attribué' : 'était déjà attribué'}; MFA TOTP sera exigée à la prochaine connexion.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Échec de l’attribution du rôle.');
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
