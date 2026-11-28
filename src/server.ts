import pg from 'pg';
import {buildApp} from './app/build-app.js';
import {env, settings} from './config/env.js';
import {MemoryRepository} from './modules/core/memory-repository.js';
import type {Repository} from './modules/core/repository.js';
import {PostgresRepository} from './infrastructure/db/postgres-repository.js';
import {runMigrations} from './infrastructure/db/migrate.js';

let pool: pg.Pool | undefined;
let repository: Repository;
if (env.DATABASE_URL) {
  // Bounded pool and query time so a slow database sheds load instead of piling up requests; size = DB max_connections / replicas.
  pool = new pg.Pool({connectionString: env.DATABASE_URL, max: env.DB_POOL_MAX, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30_000, statement_timeout: 10_000});
  // An idle client losing its connection emits here; without a listener Node crashes the process.
  pool.on('error', error => console.error('idle postgres client error', error));
  await runMigrations(pool, 'db');
  repository = new PostgresRepository(pool);
} else {
  if (env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production');
  repository = new MemoryRepository();
}

const app = buildApp({repository});
app.addHook('onClose', async () => { await pool?.end(); });
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { app.close().then(() => process.exit(0), () => process.exit(1)); });
app.listen({port: settings.port, host: '0.0.0.0'}).catch(err => { app.log.error(err); process.exit(1); });
