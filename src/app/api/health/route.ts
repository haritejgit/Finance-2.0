import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const startedAt = Date.now();
  try {
    await query("SELECT 1 AS ok");
    return NextResponse.json(
      {
        ok: true,
        status: "healthy",
        database: "connected",
        latencyMs: Date.now() - startedAt,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    console.error("[Health Check Error]", err);
    return NextResponse.json(
      {
        ok: false,
        status: "unhealthy",
        database: "disconnected",
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}
