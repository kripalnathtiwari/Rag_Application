import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from './pool.js';
import { getLogger } from '../config/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations(migrationsDir?: string): Promise<string[]> {
  const logger = getLogger();
  const pool = getPool();
  const dir = migrationsDir ?? path.resolve(__dirname, '../../migrations');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const entries = await readdir(dir);
  const sqlFiles = entries.filter((f) => f.endsWith('.sql')).sort();
  const appliedNow: string[] = [];

  for (const filename of sqlFiles) {
    const fullPath = path.join(dir, filename);
    const sql = await readFile(fullPath, 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');

    const existing = await pool.query<{ checksum: string }>(
      'SELECT checksum FROM schema_migrations WHERE filename = $1',
      [filename],
    );

    if (existing.rowCount && existing.rowCount > 0) {
      if (existing.rows[0]?.checksum !== checksum) {
        throw new Error(`Migration checksum mismatch for ${filename}. Refusing to proceed.`);
      }
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
        [filename, checksum],
      );
      await client.query('COMMIT');
      appliedNow.push(filename);
      logger.info({ filename }, 'Applied database migration');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      logger.error({ err, filename }, 'Failed applying migration');
      throw err;
    } finally {
      client.release();
    }
  }

  return appliedNow;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runMigrations()
    .then(async (applied) => {
      const logger = getLogger();
      logger.info({ appliedCount: applied.length, applied }, 'Migrations completed');
      await closePool();
    })
    .catch(async (err) => {
      const logger = getLogger();
      logger.fatal({ err }, 'Migration failed');
      await closePool();
      process.exit(1);
    });
}
