import { NextResponse } from "next/server";
import { z } from "zod";
import { requireOwnerSession } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { apiError } from "@/lib/server/http";
import { walletSettingsSchema } from "@/lib/domain/validation";

const accountSettingsSchema = z.object({
  wallets: walletSettingsSchema.optional(),
  accountNotes: z.string().max(20_000, "Account notes cannot exceed 20,000 characters.").optional(),
});

export async function PATCH(req: Request) {
  try {
    const { profile } = await requireOwnerSession();
    const body = accountSettingsSchema.parse(await req.json());
    const now = Date.now();

    const nextCash = body.wallets?.cashOpeningBalance ?? profile.cashOpeningBalance;
    const nextPhone = body.wallets?.phonepeOpeningBalance ?? profile.phonepeOpeningBalance;
    const nextDate =
      body.wallets !== undefined ? body.wallets.walletOpeningDate : profile.walletOpeningDate;
    const nextNotes = body.accountNotes !== undefined ? body.accountNotes : profile.accountNotes;

    await query(
      `UPDATE profiles
       SET cash_opening_balance = $1,
           phonepe_opening_balance = $2,
           wallet_opening_date = $3,
           account_notes = $4,
           updated_at = $5
       WHERE id = $6`,
      [nextCash, nextPhone, nextDate, nextNotes, now, profile.id]
    );

    return NextResponse.json({
      privateSettings: {
        cashOpeningBalance: nextCash,
        phonepeOpeningBalance: nextPhone,
        walletOpeningDate: nextDate,
        accountNotes: nextNotes,
      },
    });
  } catch (err) {
    return apiError(err);
  }
}
