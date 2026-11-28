import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, afterEach, describe, it } from 'vitest';
import { runMigrations } from '../../src/infrastructure/db/migrate.js';
import { PostgresRepository } from '../../src/infrastructure/db/postgres-repository.js';
import { seedDemo } from '../../src/infrastructure/db/seed-demo.js';
import type { Repository } from '../../src/modules/core/repository.js';
import { repositoryContract } from './repository-contract.js';

// Same contract against a real Postgres server (e.g. the docker compose one). Opt-in:
// TEST_DATABASE_URL=postgres://medicine:medicine@localhost:5432/postgres npx vitest run test/unit/postgres-server.test.ts
const url = process.env.TEST_DATABASE_URL;
const DB_DIR = fileURLToPath(new URL('../../db', import.meta.url));
const NOW = 1_700_000_000_123;

if (!url) {
  describe.skip('PostgresRepository (server): set TEST_DATABASE_URL to run', () => { it('skipped', () => {}); });
} else {
  // A throwaway database per test, so every test starts empty and runs the real migrations.
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  const open: { pool: pg.Pool; name: string }[] = [];
  let n = 0;
  const makeRepo = async (): Promise<Repository> => {
    const name = `healthos_contract_${process.pid}_${++n}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const target = new URL(url);
    target.pathname = `/${name}`;
    const pool = new pg.Pool({ connectionString: target.toString(), max: 4 });
    open.push({ pool, name });
    await runMigrations(pool, DB_DIR);
    const repo = new PostgresRepository(pool);
    await seedDemo(repo, NOW);
    return repo;
  };
  afterEach(async () => {
    for (const { pool, name } of open.splice(0)) {
      await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    }
  });
  afterAll(() => admin.end());
  repositoryContract('PostgresRepository (server)', makeRepo);
}
