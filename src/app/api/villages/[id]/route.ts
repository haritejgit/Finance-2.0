import { NextResponse } from "next/server";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { mapVillageRow } from "@/lib/server/mappers";
import { startOfLocalDay } from "@/lib/domain/dates";
import { villageUpdateSchema } from "@/lib/domain/validation";
import type { RouteHistorySegment } from "@/lib/domain/types";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = villageUpdateSchema.parse(await req.json());

    const updated = await withTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT * FROM villages WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [id, ownerId]
      );
      if (existingRes.rows.length === 0) return null;

      const existing = mapVillageRow(existingRes.rows[0]);
      const nextName = body.name ?? existing.name;
      const nextDay = body.dayOfWeek ?? existing.dayOfWeek;
      const nextShift = body.shift ?? existing.shift;
      const history: RouteHistorySegment[] = [...existing.routeHistory];

      // PRD §5.2: Moving a village closes the open segment at start of effective local day
      // and appends a new open segment. Do not append duplicate if day & shift match.
      if (nextDay !== existing.dayOfWeek || nextShift !== existing.shift) {
        const effectiveStart = startOfLocalDay(Date.now());
        if (history.length > 0) {
          const last = history[history.length - 1];
          if (last.dayOfWeek !== nextDay || last.shift !== nextShift) {
            if (last.to === null) {
              history[history.length - 1] = { ...last, to: effectiveStart };
            }
            history.push({ dayOfWeek: nextDay, shift: nextShift, from: effectiveStart, to: null });
          }
        } else {
          history.push({ dayOfWeek: existing.dayOfWeek, shift: existing.shift, from: existing.createdAt, to: effectiveStart });
          history.push({ dayOfWeek: nextDay, shift: nextShift, from: effectiveStart, to: null });
        }
      }

      const res = await client.query(
        `UPDATE villages
         SET name = $1, day_of_week = $2, shift = $3, route_history = $4::jsonb
         WHERE id = $5 AND owner_id = $6
         RETURNING *`,
        [nextName, nextDay, nextShift, JSON.stringify(history), id, ownerId]
      );
      return mapVillageRow(res.rows[0]);
    });

    if (!updated) return badRequest("Village not found.", 404);
    return NextResponse.json({ village: updated });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;

    const deleted = await withTransaction(async (client) => {
      const res = await client.query(
        `DELETE FROM villages WHERE id = $1 AND owner_id = $2 RETURNING id`,
        [id, ownerId]
      );
      return res.rowCount ?? 0;
    });

    if (deleted === 0) return badRequest("Village not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
