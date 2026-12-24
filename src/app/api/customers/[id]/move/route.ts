import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession, generateId } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";
import { mapCustomerRow } from "@/lib/server/mappers";
import { getIsoWeekLabel, toDateInputValue } from "@/lib/domain/dates";
import type { MoveMeta, VillageHistorySegment } from "@/lib/domain/types";

const moveSchema = z.object({
  targetVillageId: z.string().trim().min(1).max(80),
});

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const { targetVillageId } = moveSchema.parse(await req.json());

    const result = await withTransaction(async (client) => {
      const custRes = await client.query(
        `SELECT * FROM customers WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [id, ownerId]
      );
      if (custRes.rows.length === 0) {
        return { error: "Customer not found.", status: 404 as const };
      }
      const customer = mapCustomerRow(custRes.rows[0]);
      if (customer.villageId === targetVillageId) {
        return { error: "Customer is already in this village.", status: 400 as const };
      }

      const oldVilRes = await client.query(
        `SELECT name FROM villages WHERE id = $1 AND owner_id = $2`,
        [customer.villageId, ownerId]
      );
      const oldVillageName = String(oldVilRes.rows[0]?.name ?? "");

      const newVilRes = await client.query(
        `SELECT * FROM villages WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [targetVillageId, ownerId]
      );
      if (newVilRes.rows.length === 0) {
        return { error: "Destination village not found.", status: 404 as const };
      }
      const newVillageName = String(newVilRes.rows[0].name);

      // Assign next book number in destination village (including tombstones)
      const maxRes = await client.query(
        `SELECT COALESCE(MAX(numerical_id), 0)::int AS max_id
         FROM customers WHERE owner_id = $1 AND village_id = $2`,
        [ownerId, targetVillageId]
      );
      const nextBookNumber = Number(maxRes.rows[0]?.max_id ?? 0) + 1;

      const now = Date.now();
      const isoWeek = getIsoWeekLabel(now);
      const history: VillageHistorySegment[] = [...customer.villageHistory];
      if (history.length > 0 && history[history.length - 1].toIsoWeek === null) {
        history[history.length - 1] = { ...history[history.length - 1], toIsoWeek: isoWeek };
      }
      history.push({
        villageId: targetVillageId,
        villageName: newVillageName,
        fromIsoWeek: isoWeek,
        toIsoWeek: null,
        bookNumber: nextBookNumber,
      });

      const moveMeta: MoveMeta = {
        movedAt: now,
        previousVillageId: customer.villageId,
        previousVillageName: oldVillageName,
        previousBookNumber: customer.numericalId,
        fromVillageId: customer.villageId,
        toVillageId: targetVillageId,
        movedOnPersonalWeekDate: toDateInputValue(now),
        movedFromBookNumber: customer.numericalId,
      };

      // PRD §6.8: Insert inactive tombstone in old village reserving old book number
      if (customer.numericalId !== null) {
        const tombstoneId = generateId("tmb");
        await client.query(
          `INSERT INTO customers (
            id, owner_id, village_id, numerical_id, name, phone, alt_phone, aadhaar,
            location_desc, active, is_blocked_tombstone, created_at, cycle_start_day,
            village_history, renewal_revision
          ) VALUES (
            $1, $2, $3, $4, '[Blocked ID]', '', '', '',
            'Reserved after village move', FALSE, TRUE, $5, 0, '[]'::jsonb, 0
          )`,
          [tombstoneId, ownerId, customer.villageId, customer.numericalId, now]
        );
      }

      const updatedRes = await client.query(
        `UPDATE customers
         SET village_id = $1, numerical_id = $2, village_history = $3::jsonb, move_meta = $4::jsonb
         WHERE id = $5 AND owner_id = $6
         RETURNING *`,
        [targetVillageId, nextBookNumber, JSON.stringify(history), JSON.stringify(moveMeta), id, ownerId]
      );

      return { customer: mapCustomerRow(updatedRes.rows[0]) };
    });

    if ("error" in result) return badRequest(result.error ?? "Move failed.", result.status);
    return NextResponse.json(result);
  } catch (err) {
    return apiError(err);
  }
}
