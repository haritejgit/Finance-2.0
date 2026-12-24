import { NextResponse } from "next/server";
import { z } from "zod";
import { generateId, hashPassword, requireOwnerSession } from "@/lib/server/auth";
import { query, withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { toDateInputValue } from "@/lib/domain/dates";

const createNestedSchema = z.object({
  email: z.string().trim().email("Enter a valid email address.").max(240),
  password: z.string().min(6, "Password must be at least 6 characters.").max(128),
  label: z.string().trim().max(120).optional().default("Vacation Cover"),
  openingFund: z.number().finite().min(0).optional().default(0),
});

export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const res = await query(
      `SELECT na.id, na.owner_id, na.email, na.label, na.opening_fund, na.active, na.created_at
       FROM nested_accounts na
       WHERE na.owner_id = $1
       ORDER BY na.created_at DESC`,
      [ownerId]
    );
    return NextResponse.json({
      accounts: res.rows.map((r) => ({
        id: String(r.id),
        ownerId: String(r.owner_id),
        email: String(r.email),
        label: String(r.label),
        openingFund: Number(r.opening_fund),
        active: Boolean(r.active),
        createdAt: Number(r.created_at),
      })),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const body = createNestedSchema.parse(await req.json());
    const email = body.email.toLowerCase();
    const label = body.label.trim() || "Vacation Cover";

    const created = await withTransaction(async (client) => {
      const exists = await client.query(`SELECT id FROM profiles WHERE LOWER(email) = $1 LIMIT 1`, [email]);
      if (exists.rows.length > 0) {
        return { error: "An account with this email already exists.", status: 409 as const };
      }

      const id = generateId("nst");
      const now = Date.now();
      const pwHash = hashPassword(body.password);

      // PRD §14.1: Create nested profile without switching owner's session.
      await client.query(
        `INSERT INTO profiles (
          id, email, password_hash, email_verified, role, parent_owner_id, active, display_name,
          account_notes, cash_opening_balance, phonepe_opening_balance, wallet_opening_date,
          created_at, updated_at
        ) VALUES ($1,$2,$3,TRUE,'nested',$4,TRUE,$5,'',0,0,NULL,$6,$6)`,
        [id, email, pwHash, ownerId, label, now]
      );

      await client.query(
        `INSERT INTO nested_accounts (id, owner_id, email, label, opening_fund, active, created_at)
         VALUES ($1,$2,$3,$4,$5,TRUE,$6)`,
        [id, ownerId, email, label, body.openingFund, now]
      );

      if (body.openingFund > 0) {
        const dateKey = toDateInputValue(now);
        const fundId = `${ownerId}_nested_${id}_${dateKey}`;
        await client.query(
          `INSERT INTO balancing_funds (id, owner_id, nested_user_id, date_key, amount, is_nested, updated_at)
           VALUES ($1,$2,$3,$4,$5,TRUE,$6)
           ON CONFLICT (id) DO UPDATE SET amount=EXCLUDED.amount, updated_at=EXCLUDED.updated_at`,
          [fundId, ownerId, id, dateKey, body.openingFund, now]
        );
      }

      return { account: { id, ownerId, email, label, openingFund: body.openingFund, active: true, createdAt: now } };
    });

    if ("error" in created) return badRequest(created.error ?? "Failed.", created.status);
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
