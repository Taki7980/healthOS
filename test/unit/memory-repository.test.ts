import { MemoryRepository } from '../../src/modules/core/memory-repository.js';
import { seedData } from '../../src/modules/core/seed.js';
import { repositoryContract } from './repository-contract.js';

// Same contract as Postgres, so dev/test behaviour cannot drift from production.
repositoryContract('MemoryRepository', async () => new MemoryRepository(seedData(1_700_000_000_123)));
