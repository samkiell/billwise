import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySession } from "./session";

/** Defence in depth for owner API routes: valid session and a same-origin request. */
export async function requireOwner(request: NextRequest): Promise<NextResponse | null> {
  if (!(await verifySession(request.cookies.get(SESSION_COOKIE)?.value))) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  if (request.method !== "GET") {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host")) {
      return NextResponse.json({ error: "Cross-origin request refused" }, { status: 403 });
    }
  }
  return null;
}

export function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}
