import pg from "pg";

/**
 * Connection to the local Supabase Postgres as the migration owner (`postgres`).
 * Used ONLY by tests to seed fixtures and then impersonate runtime roles with SET LOCAL ROLE.
 * Apps and the worker never connect as this role (ADR 0006).
 */
export function connectionString(): string {
  const url = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  if (!/^postgres(ql)?:\/\/[^@]+@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
    // Fail fast: these tests create and roll back fixtures; never point them at a remote database.
    throw new Error("TEST_DATABASE_URL must point at a local database");
  }
  return url;
}

/**
 * Run `fn` inside a transaction that is always rolled back, so each test sees a clean database
 * and leaves nothing behind.
 */
export async function inRollbackTx<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: connectionString() });
  await client.connect();
  try {
    await client.query("BEGIN");
    return await fn(client);
  } finally {
    try {
      await client.query("ROLLBACK");
    } finally {
      await client.end();
    }
  }
}

export interface Claims {
  sub: string;
  tenant_id?: string;
  aal: "aal1" | "aal2";
  role: "authenticated";
}

/**
 * Become a signed-in client for the rest of the transaction: switch to the `authenticated` role
 * and set the JWT claims exactly as PostgREST does for a real request.
 */
export async function actAs(client: pg.Client, claims: Claims): Promise<void> {
  await client.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
  await client.query("SET LOCAL ROLE authenticated");
}

/** Return to the migration-owner role inside the same transaction (for assertions/fixtures). */
export async function actAsOwner(client: pg.Client): Promise<void> {
  await client.query("RESET ROLE");
  await client.query("SELECT set_config('request.jwt.claims', '', true)");
}

/** Run a statement inside a savepoint and return the Postgres error code it raised, if any. */
export async function errorCodeOf(client: pg.Client, sql: string, params: unknown[] = []): Promise<string | null> {
  await client.query("SAVEPOINT probe");
  try {
    await client.query(sql, params);
    await client.query("RELEASE SAVEPOINT probe");
    return null;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT probe");
    return (err as { code?: string }).code ?? "unknown";
  }
}
