import { NextResponse, type NextRequest } from "next/server";

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function getAllowedOrigins(req: NextRequest): Set<string> {
  const allowed = new Set<string>([req.nextUrl.origin]);
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const hostHeader = req.headers.get("host")?.split(",")[0]?.trim();
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();

  for (const h of [forwardedHost, hostHeader]) {
    if (!h) continue;
    const proto = forwardedProto || (h.startsWith("localhost") ? "http" : "https");
    try {
      allowed.add(new URL(`${proto}://${h}`).origin);
      // Cloudflare Tunnel terminates TLS and sets https externally even if proto header is omitted
      allowed.add(new URL(`https://${h}`).origin);
    } catch {
      // ignore malformed host header
    }
  }

  for (const candidate of [
    process.env.APP_ORIGIN,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.RENDER_EXTERNAL_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : undefined,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
  ]) {
    if (!candidate) continue;
    try {
      allowed.add(new URL(candidate.trim()).origin);
    } catch {
      // ignore malformed env
    }
  }
  return allowed;
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (pathname.startsWith("/api/")) {
    const allowedOrigins = getAllowedOrigins(req);
    const originHeader = req.headers.get("origin");
    const fetchSite = req.headers.get("sec-fetch-site");

    // Reject cross-origin preflights and explicit cross-site requests.
    if (req.method === "OPTIONS") {
      if (!originHeader || !allowedOrigins.has(originHeader)) {
        return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
      }
      return new NextResponse(null, { status: 204 });
    }

    if (MUTATION_METHODS.has(req.method)) {
      if (fetchSite === "cross-site") {
        return NextResponse.json({ error: "Cross-site mutation blocked (CSRF)." }, { status: 403 });
      }
      if (originHeader && !allowedOrigins.has(originHeader)) {
        return NextResponse.json({ error: "Origin mismatch blocked (CSRF)." }, { status: 403 });
      }
      const referer = req.headers.get("referer");
      if (!originHeader && referer) {
        try {
          if (!allowedOrigins.has(new URL(referer).origin)) {
            return NextResponse.json({ error: "Referer mismatch blocked (CSRF)." }, { status: 403 });
          }
        } catch {
          return NextResponse.json({ error: "Invalid referer blocked." }, { status: 403 });
        }
      }
    }

    const res = NextResponse.next();
    res.headers.set("Cache-Control", "private, no-store, no-cache, must-revalidate");
    res.headers.set("Pragma", "no-cache");
    res.headers.set("Vary", "Cookie, Origin");
    return res;
  }

  const res = NextResponse.next();
  // Ensure authenticated app shells and dynamic ledger pages are never publicly cached.
  if (
    !pathname.startsWith("/_next/") &&
    pathname !== "/manifest.json" &&
    pathname !== "/sw.js" &&
    !pathname.endsWith(".png") &&
    !pathname.endsWith(".svg") &&
    !pathname.endsWith(".ico")
  ) {
    res.headers.set("Cache-Control", "private, no-store");
    res.headers.set("Vary", "Cookie");
  }
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
