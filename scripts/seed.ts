import pg from 'pg';
import { PostgresRepository } from '../src/infrastructure/db/postgres-repository.js';
import { seedDemo } from '../src/infrastructure/db/seed-demo.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: url });
try {
  const seeded = await seedDemo(new PostgresRepository(pool));
  console.log(seeded ? 'Demo data seeded' : 'Medicines already exist; seed skipped');
} finally {
  await pool.end();
}
