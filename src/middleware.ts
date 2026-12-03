import { NextResponse, type NextRequest } from "next/server";
import {
  isAuthEnabled,
  parseCookieHeader,
  SESSION_COOKIE_NAME,
  verifySessionToken,
} from "./lib/auth/token";

const PUBLIC_PREFIXES = [
  "/login",
  "/invite/",
  "/api/auth/",
  "/api/health",
  "/_next/",
  "/favicon.ico",
];

export async function middleware(req: NextRequest) {
  if (!isAuthEnabled()) {
    return NextResponse.next();
  }

  const { pathname, search } = req.nextUrl;
  if (PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix))) {
    return NextResponse.next();
  }

  const rawToken = parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  const verified = await verifySessionToken(rawToken);
  if (verified) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "Chưa đăng nhập hoặc phiên truy cập đã hết hạn." },
      { status: 401 },
    );
  }

  const loginUrl = new URL("/login", req.url);
  if (pathname !== "/") {
    loginUrl.searchParams.set("next", `${pathname}${search}`);
  }
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
