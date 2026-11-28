import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Queryable } from './queryable.js';

// Applies every *.sql file in `dir` (name order) that is not yet recorded in schema_migrations.
export const runMigrations = async (db: Queryable, dir = 'db'): Promise<string[]> => {
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const recorded = await db.query<{ name: string }>('SELECT name FROM schema_migrations');
  const done = new Set(recorded.rows.map(r => r.name));
  const files = (await readdir(dir)).filter(f => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = await readFile(path.join(dir, file), 'utf8');
    // shortcut: splits on statement-ending semicolons (line end), so no dollar-quoted bodies or semicolons in comments; PGlite and the extended protocol reject multi-statement text. Upgrade to a real migration tool when functions/triggers appear.
    for (const statement of sql.split(/;\s*$/m).map(s => s.trim()).filter(Boolean)) await db.query(statement);
    await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    applied.push(file);
  }
  return applied;
};
