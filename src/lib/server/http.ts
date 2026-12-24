import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ForbiddenError, UnauthorizedError } from "./auth";
import { getTrustedAppBaseUrl } from "./origin";

export { getTrustedAppBaseUrl };

export function apiError(err: unknown) {
  if (err instanceof UnauthorizedError) {
    return NextResponse.json({ error: err.message }, { status: 401 });
  }
  if (err instanceof ForbiddenError) {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err instanceof ZodError) {
    const first = err.issues[0];
    return NextResponse.json(
      { error: first?.message || "Invalid request input.", issues: err.issues },
      { status: 400 }
    );
  }
  const errName = err instanceof Error ? err.name : "UnknownError";
  const errCode =
    err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : undefined;
  console.error("[API Error]", { name: errName, code: errCode });

  const msg =
    process.env.NODE_ENV === "production"
      ? "Unexpected server error. Please try again."
      : err instanceof Error
        ? err.message
        : "Unexpected server error.";
  return NextResponse.json({ error: msg }, { status: 500 });
}

export function badRequest(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Backward-compatible alias that ignores any request Host headers.
 */
export function getAppBaseUrl(): string {
  return getTrustedAppBaseUrl();
}
