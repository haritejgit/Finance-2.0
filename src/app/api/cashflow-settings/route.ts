import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";

const schema = z.object({
  minimumCashReserve: z.number().finite().min(0).max(1e12),
});

export async function GET() {
  try {
    const { ownerId } = await requireOwnerSession();
    const res = await query(`SELECT minimum_cash_reserve, updated_at FROM cashflow_settings WHERE owner_id = $1`, [ownerId]);
    return NextResponse.json({
      minimumCashReserve: res.rows.length > 0 ? Number(res.rows[0].minimum_cash_reserve) : 0,
      updatedAt: res.rows.length > 0 ? Number(res.rows[0].updated_at) : null,
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const body = schema.parse(await req.json());
    const now = Date.now();
    await query(
      `INSERT INTO cashflow_settings (owner_id, minimum_cash_reserve, updated_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (owner_id) DO UPDATE SET minimum_cash_reserve = EXCLUDED.minimum_cash_reserve, updated_at = EXCLUDED.updated_at`,
      [ownerId, body.minimumCashReserve, now]
    );
    return NextResponse.json({ minimumCashReserve: body.minimumCashReserve, updatedAt: now });
  } catch (err) {
    return apiError(err);
  }
}
