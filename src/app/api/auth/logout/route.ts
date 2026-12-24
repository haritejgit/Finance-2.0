import { NextResponse } from "next/server";
import { destroyCurrentSession } from "@/lib/server/auth";
import { apiError } from "@/lib/server/http";

export async function POST() {
  try {
    await destroyCurrentSession();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiError(err);
  }
}
