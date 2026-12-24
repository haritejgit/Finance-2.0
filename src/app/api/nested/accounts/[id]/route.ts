import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { withTransaction } from "@/lib/server/db";
import { apiError, badRequest } from "@/lib/server/http";

const patchSchema = z.object({
  active: z.boolean().optional(),
  label: z.string().trim().min(1).max(120).optional(),
});

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const body = patchSchema.parse(await req.json());

    const updated = await withTransaction(async (client) => {
      const existing = await client.query(
        `SELECT * FROM nested_accounts WHERE id = $1 AND owner_id = $2 FOR UPDATE`,
        [id, ownerId]
      );
      if (existing.rows.length === 0) return null;
      const nextActive = body.active !== undefined ? body.active : Boolean(existing.rows[0].active);
      const nextLabel = body.label !== undefined ? body.label : String(existing.rows[0].label);

      await client.query(
        `UPDATE nested_accounts SET active = $1, label = $2 WHERE id = $3 AND owner_id = $4`,
        [nextActive, nextLabel, id, ownerId]
      );
      await client.query(
        `UPDATE profiles SET active = $1, display_name = $2, updated_at = $3 WHERE id = $4 AND parent_owner_id = $5`,
        [nextActive, nextLabel, Date.now(), id, ownerId]
      );
      if (!nextActive) {
        await client.query(`DELETE FROM sessions WHERE user_id = $1`, [id]);
      }
      return { id, active: nextActive, label: nextLabel };
    });

    if (!updated) return badRequest("Nested account not found.", 404);
    return NextResponse.json({ account: updated });
  } catch (err) {
    return apiError(err);
  }
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { ownerId } = await requireOwnerSession();
    const { id } = await context.params;
    const deleted = await withTransaction(async (client) => {
      const check = await client.query(
        `SELECT id FROM nested_accounts WHERE id = $1 AND owner_id = $2`,
        [id, ownerId]
      );
      if (check.rows.length === 0) return false;
      await client.query(`DELETE FROM nested_accounts WHERE id = $1 AND owner_id = $2`, [id, ownerId]);
      await client.query(`DELETE FROM profiles WHERE id = $1 AND parent_owner_id = $2 AND role = 'nested'`, [id, ownerId]);
      return true;
    });
    if (!deleted) return badRequest("Nested account not found.", 404);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
