import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Builds the Prisma PostgreSQL driver adapter.
 *
 * With Prisma 7 driver adapters the `schema` query parameter of `DATABASE_URL`
 * is not applied by the adapter automatically. Without it, an isolated schema
 * (used by tests and preview environments) would be silently ignored and every
 * query would fall back to `public`. We forward a validated schema name so the
 * URL remains the single source of truth.
 */
export function prismaPgAdapter(connectionString: string): PrismaPg {
  const schema = readSchema(connectionString);
  if (!schema) return new PrismaPg({ connectionString });
  // `schema` makes Prisma qualify its generated SQL; `search_path` makes raw
  // SQL (wallet ledger, partial indexes) resolve the same schema.
  return new PrismaPg(
    { connectionString, options: `-c search_path=${schema}` },
    { schema },
  );
}

export function readSchema(connectionString: string): string | undefined {
  try {
    const schema = new URL(connectionString).searchParams.get('schema');
    return schema && /^[A-Za-z_][A-Za-z0-9_]*$/.test(schema) ? schema : undefined;
  } catch {
    return undefined;
  }
}
