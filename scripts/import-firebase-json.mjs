import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { importLegacyCollectionsInTx } from "../src/lib/server/firebaseImport.ts";

function loadEnvLocal() {
  try {
    const envPath = resolve(process.cwd(), ".env.local");
    const content = readFileSync(envPath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (!process.env[key]) process.env[key] = value;
    }
  } catch {
    // ignore
  }
}

loadEnvLocal();

const jsonPath = process.argv[2] || "firebase-export-finance-for-ios.json";
const targetOwnerId = process.argv[3];
const sourceOwnerUid = process.argv[4];

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}

const raw = JSON.parse(readFileSync(resolve(process.cwd(), jsonPath), "utf8"));
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();

try {
  let ownerId = targetOwnerId;
  if (!ownerId) {
    const res = await client.query(
      `SELECT id, email FROM profiles WHERE role = 'owner' ORDER BY created_at ASC LIMIT 1`
    );
    if (res.rows.length === 0) {
      throw new Error("No owner profile found in database.");
    }
    ownerId = String(res.rows[0].id);
    console.log(`Target owner: ${ownerId} (${res.rows[0].email})`);
  }

  await client.query("BEGIN");
  const counts = await importLegacyCollectionsInTx(client, ownerId, raw, sourceOwnerUid);
  await client.query("COMMIT");
  console.log("Import complete:", JSON.stringify(counts, null, 2));
} catch (err) {
  await client.query("ROLLBACK");
  console.error("Import failed:", err);
  process.exit(1);
} finally {
  client.release();
  await pool.end();
}
