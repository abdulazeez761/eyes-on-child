import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

export function createPgPool(databaseUrl: string): pg.Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export async function runInitialMigration(pool: pg.Pool): Promise<void> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const sqlPath = path.join(dir, '..', 'migrations', '001_initial_schema.sql');
  const sql = await fs.readFile(sqlPath, 'utf8');
  await pool.query(sql);
}
