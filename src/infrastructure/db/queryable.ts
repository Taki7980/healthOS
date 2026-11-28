// Structural subset of pg.Pool / pg.PoolClient / PGlite, so the repository runs against either.
export type Queryable = { query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }> };
