import { NextResponse } from "next/server";
import { z } from "zod";
import { generateId, requireSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

const expSchema = z.object({
  amount: z.number().finite().gt(0).max(1e12),
  date: z.number().finite().min(0),
  note: z.string().max(1000).optional().default(""),
});

export async function GET() {
  try {
    const { profile, ownerId } = await requireSession();
    const res =
      profile.role === "owner"
        ? await query(
            `SELECT e.*, na.label AS account_label FROM nested_staging_expenses e
             LEFT JOIN nested_accounts na ON na.id = e.nested_user_id
             WHERE e.owner_id = $1 ORDER BY e.date DESC, e.created_at DESC`,
            [ownerId]
          )
        : await query(
            `SELECT e.*, NULL::text AS account_label FROM nested_staging_expenses e
             WHERE e.owner_id = $1 AND e.nested_user_id = $2
             ORDER BY e.date DESC, e.created_at DESC LIMIT 10`,
            [ownerId, profile.id]
          );

    return NextResponse.json({
      expenses: res.rows.map((r) => ({
        id: String(r.id),
        ownerId: String(r.owner_id),
        nestedUserId: String(r.nested_user_id),
        accountLabel: r.account_label ? String(r.account_label) : "Nested Account",
        amount: Number(r.amount),
        date: Number(r.date),
        note: String(r.note),
        createdAt: Number(r.created_at),
      })),
    });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { profile, ownerId } = await requireSession();
    if (profile.role !== "nested") {
      return badRequest("Only nested collectors create staging expenses.", 403);
    }
    const body = expSchema.parse(await req.json());
    const id = generateId("nexp");
    const now = Date.now();
    await query(
      `INSERT INTO nested_staging_expenses (id, owner_id, nested_user_id, amount, date, note, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, ownerId, profile.id, body.amount, body.date, body.note, now]
    );
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
