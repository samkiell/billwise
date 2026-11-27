import { NextRequest, NextResponse } from "next/server";
import { Store } from "../../../lib/store";
import { execute } from "../../../lib/payments";
import { fixtures } from "../../../lib/fixtures";
import { equal, sessionToken } from "../../../lib/session";
import { z } from "zod";

export const dynamic = "force-dynamic";
const actionSchema = z.object({ action: z.enum(["login","renewal","traps","pause","resume","approve","reject"]), id: z.string().optional(), password: z.string().optional() });

function allowed(request: NextRequest) {
  if ((process.env.INBOX_SOURCE ?? "fixtures") === "fixtures" && !process.env.OWNER_PASSWORD) return true;
  const expected = sessionToken();
  return Boolean(expected && equal(request.cookies.get("billwise_session")?.value ?? "", expected));
}

export async function GET(request: NextRequest) {
  if (!allowed(request)) return NextResponse.json({error:"Sign in to Billwise"}, {status:401});
  const store = new Store();
  try {
    if (request.nextUrl.searchParams.get("export") === "jsonl") {
      const rows = store.db.prepare("SELECT * FROM audit ORDER BY id").iterate();
      const data = Array.from(rows, row => JSON.stringify(row)).join("\n");
      return new Response(data + "\n", {headers:{"content-type":"application/x-ndjson","content-disposition":"attachment; filename=billwise-audit.jsonl"}});
    }
    return NextResponse.json(store.snapshot());
  } finally {store.db.close();}
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== request.headers.get("host")) return NextResponse.json({error:"Invalid request origin"}, {status:403});
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({error:"Invalid action"}, {status:400});
  const {action,id,password} = parsed.data;
  if (action === "login") {
    const token = sessionToken();
    if (!token || !password || !equal(password, process.env.OWNER_PASSWORD!)) return NextResponse.json({error:"Invalid password"}, {status:401});
    const response = NextResponse.json({ok:true});
    response.cookies.set("billwise_session", token, {httpOnly:true,sameSite:"strict",secure:request.nextUrl.protocol === "https:",maxAge:28800,path:"/"});
    return response;
  }
  if (!allowed(request)) return NextResponse.json({error:"Sign in to Billwise"}, {status:401});
  const store = new Store();
  try {
    if (action === "pause" || action === "resume") store.pause(action === "pause", "web");
    if (action === "renewal" || action === "traps") {
      if ((process.env.INBOX_SOURCE ?? "fixtures") !== "fixtures" || store.paused()) return NextResponse.json({error:"Fixtures unavailable while paused or in Gmail mode"}, {status:409});
      const samples = fixtures();
      for (const sample of action === "renewal" ? samples.slice(0,1) : samples.slice(1,-1)) store.ingest(sample.mail, sample.facts, "fixture");
    }
    if (action === "approve" || action === "reject") {
      if (!id || !store.decide(id, action === "approve", "web")) return NextResponse.json({error:"Approval is unavailable or already handled"}, {status:409});
      // The worker owns live dispatch. Fixtures can run with the dashboard alone.
      if (action === "approve" && store.snapshot().intents.find(intent => intent.id === id)?.channel === "fixture") await execute(store, id);
    }
    return NextResponse.json(store.snapshot());
  } finally { store.db.close(); }
}
