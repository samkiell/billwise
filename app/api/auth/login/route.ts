import { NextResponse, type NextRequest } from "next/server";
import { constantTimeEqual, createSession, SESSION_COOKIE, SESSION_TTL_MS } from "@/lib/session";

const attempts = new Map<string, number[]>();

export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const recent = (attempts.get(ip) ?? []).filter((t) => Date.now() - t < 60_000);
  if (recent.length >= 5) return NextResponse.json({ error: "Too many attempts. Wait a minute." }, { status: 429 });
  attempts.set(ip, [...recent, Date.now()]);

  const expected = process.env.OWNER_PASSWORD;
  if (!expected) return NextResponse.json({ error: "OWNER_PASSWORD is not set on the server." }, { status: 500 });
  const body = (await request.json().catch(() => ({}))) as { password?: unknown };
  if (typeof body.password !== "string" || !constantTimeEqual(body.password, expected)) {
    return NextResponse.json({ error: "Wrong password." }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, await createSession(), {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
  return res;
}
