import dotenv from 'dotenv';
import { defineConfig } from 'prisma/config';

dotenv.config({ path: '../../.env' });

// `prisma generate` does not connect to a database, but the Prisma CLI still
// requires a datasource URL to load this config. Fall back to a local
// placeholder so a fresh clone can generate the client before `.env` exists.
// Commands that actually connect (migrate, studio) will fail clearly if the
// real DATABASE_URL is missing or wrong.
const databaseUrl =
  process.env.DATABASE_URL ??
  'postgresql://vnumber:vnumber-local-only@localhost:5432/vnumber?schema=public';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: { url: databaseUrl },
});

