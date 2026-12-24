import { NextResponse } from "next/server";
import { requireOwnerSession, requireSession, generateId } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { mapVillageRow } from "@/lib/server/mappers";
import { villageCreateSchema } from "@/lib/domain/validation";

export async function GET() {
  try {
    const { ownerId } = await requireSession();
    const res = await query(
      `SELECT * FROM villages WHERE owner_id = $1 ORDER BY name ASC`,
      [ownerId]
    );
    return NextResponse.json({ villages: res.rows.map(mapVillageRow) });
  } catch (err) {
    return apiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const { ownerId } = await requireOwnerSession();
    const body = villageCreateSchema.parse(await req.json());
    const id = generateId("vil");
    const now = Date.now();
    const routeHistory = [
      { dayOfWeek: body.dayOfWeek, shift: body.shift, from: now, to: null },
    ];

    const res = await query(
      `INSERT INTO villages (id, owner_id, name, day_of_week, shift, route_history, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
       RETURNING *`,
      [id, ownerId, body.name, body.dayOfWeek, body.shift, JSON.stringify(routeHistory), now]
    );

    return NextResponse.json({ village: mapVillageRow(res.rows[0]) }, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}
