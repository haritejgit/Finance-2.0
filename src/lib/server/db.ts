import { Pool, type PoolClient, type QueryResultRow } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var __kfPgPool: Pool | undefined;
}

export function getPool(): Pool {
  if (!globalThis.__kfPgPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not configured.");
    }
    const isServerless = Boolean(
      process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
    );
    const isConstrainedCloud = isServerless || Boolean(process.env.RENDER);
    globalThis.__kfPgPool = new Pool({
      connectionString,
      max: isServerless ? 3 : isConstrainedCloud ? 5 : 10,
      idleTimeoutMillis: isConstrainedCloud ? 10_000 : 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return globalThis.__kfPgPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<{ rows: T[]; rowCount: number }> {
  const res = await getPool().query<T>(text, params);
  return { rows: res.rows, rowCount: res.rowCount ?? 0 };
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
