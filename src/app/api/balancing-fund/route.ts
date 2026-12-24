import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { parseStrictYmd } from "@/lib/domain/dates";

const fundSchema = z.object({
  amount: z.number().finite().min(0, "Balancing fund must be 0 or greater."),
  dateKey: z.string().trim().optional().nullable(),
});

export async function GET(req: Request) {
  try {
    const { profile, ownerId } = await requireSession();
    const url = new URL(req.url);
    const dateKey = url.searchParams.get("dateKey")?.trim() || null;

    if (profile.role === "nested") {
      const id = dateKey ? `${ownerId}_nested_${profile.id}_${dateKey}` : null;
      if (id) {
        const res = await query(`SELECT amount, date_key, updated_at FROM balancing_funds WHERE id = $1`, [id]);
        if (res.rows.length > 0) {
          return NextResponse.json({ amount: Number(res.rows[0].amount), dateKey, updatedAt: Number(res.rows[0].updated_at) });
        }
      }
      const list = await query(
        `SELECT id, date_key, amount, updated_at FROM balancing_funds WHERE owner_id = $1 AND nested_user_id = $2 ORDER BY date_key DESC NULLS LAST`,
        [ownerId, profile.id]
      );
      return NextResponse.json({
        amount: list.rows.length > 0 ? Number(list.rows[0].amount) : 0,
        items: list.rows,
      });
    }

    if (dateKey) {
      const dated = await query(
        `SELECT amount, date_key, updated_at FROM balancing_funds WHERE id = $1 AND owner_id = $2`,
        [`${ownerId}_${dateKey}`, ownerId]
      );
      if (dated.rows.length > 0) {
        return NextResponse.json({
          amount: Number(dated.rows[0].amount),
          dateKey,
          updatedAt: Number(dated.rows[0].updated_at),
        });
      }
    }

    const def = await query(
      `SELECT amount, date_key, updated_at FROM balancing_funds WHERE id = $1 AND owner_id = $2`,
      [`${ownerId}_default`, ownerId]
    );
    const list = await query(
      `SELECT id, date_key, amount, updated_at FROM balancing_funds WHERE owner_id = $1 AND is_nested = FALSE ORDER BY date_key DESC NULLS LAST`,
      [ownerId]
    );
    return NextResponse.json({
      amount: def.rows.length > 0 ? Number(def.rows[0].amount) : 0,
      items: list.rows,
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { profile, ownerId } = await requireSession();
    const body = fundSchema.parse(await req.json());
    const dateKey = body.dateKey?.trim() || null;

    if (dateKey && !parseStrictYmd(dateKey)) {
      return badRequest("Invalid date key. Use YYYY-MM-DD.");
    }

    const isNested = profile.role === "nested";
    const id = isNested
      ? `${ownerId}_nested_${profile.id}_${dateKey ?? "default"}`
      : dateKey
        ? `${ownerId}_${dateKey}`
        : `${ownerId}_default`;

    const now = Date.now();
    await query(
      `INSERT INTO balancing_funds (id, owner_id, nested_user_id, date_key, amount, is_nested, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET amount = EXCLUDED.amount, updated_at = EXCLUDED.updated_at`,
      [id, ownerId, isNested ? profile.id : null, dateKey, body.amount, isNested, now]
    );

    return NextResponse.json({ id, amount: body.amount, dateKey, updatedAt: now });
  } catch (err) {
    return apiError(err);
  }
}
