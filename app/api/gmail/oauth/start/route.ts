import { NextResponse, type NextRequest } from "next/server";
import { authUrl } from "@/agent/gmail";
import { randomToken } from "@/lib/crypto";
import { env } from "@/lib/env";
import { requireOwner } from "@/lib/http";

export async function GET(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  if (!env.googleClientId || !env.googleClientSecret) {
    return NextResponse.redirect(new URL("/settings?gmail=not_configured", request.url));
  }
  const state = randomToken(16);
  const res = NextResponse.redirect(authUrl(state));
  res.cookies.set("bw_oauth_state", state, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 600 });
  return res;
}
