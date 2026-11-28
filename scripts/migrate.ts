import pg from 'pg';
import { runMigrations } from '../src/infrastructure/db/migrate.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url });
try {
  const applied = await runMigrations(pool, 'db');
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'No pending migrations');
} finally {
  await pool.end();
}
