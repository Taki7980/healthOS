import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/infrastructure/db/migrate.js';
import { PostgresRepository } from '../../src/infrastructure/db/postgres-repository.js';
import { seedDemo } from '../../src/infrastructure/db/seed-demo.js';
import type { Repository } from '../../src/modules/core/repository.js';
import { repositoryContract } from './repository-contract.js';

const DB_DIR = fileURLToPath(new URL('../../db', import.meta.url));
const NOW = 1_700_000_000_123;

// Fresh in-memory Postgres (PGlite) per repo, migrated and seeded.
const open: PGlite[] = [];
const makeRepo = async (): Promise<Repository> => {
  const db = new PGlite();
  open.push(db);
  await runMigrations(db, DB_DIR);
  const repo = new PostgresRepository(db);
  await seedDemo(repo, NOW);
  return repo;
};
afterEach(async () => {
  await Promise.all(open.splice(0).map(db => db.close()));
});

repositoryContract('PostgresRepository (PGlite)', makeRepo);

describe('PostgresRepository setup', () => {
  it('applies migrations once and skips them on rerun', async () => {
    const db = new PGlite();
    open.push(db);
    expect(await runMigrations(db, DB_DIR)).toEqual(['001_init.sql', '002_integrity.sql', '003_sweep_indexes.sql', '004_prescriptions_plan.sql', '005_performance_indexes.sql']);
    expect(await runMigrations(db, DB_DIR)).toEqual([]);
  });

  it('seeds the demo catalog once and keeps it searchable', async () => {
    const repo = await makeRepo();
    expect(await seedDemo(repo, NOW)).toBe(false);
    expect((await repo.listPharmacies()).map(p => p.id)).toEqual(['p1', 'p2', 'p3']);
    const near = await repo.findSearchablePharmaciesNear(22.5726, 88.3639, 2, NOW);
    expect(near.map(p => p.id)).toContain('p1');
  });
});
