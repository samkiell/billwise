import { NextResponse, type NextRequest } from "next/server";
import { exchangeCode, getProfile, startWatch } from "@/agent/gmail";
import { logEvent } from "@/lib/audit";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { requireOwner } from "@/lib/http";
import { updateSettings } from "@/lib/settings";
import { enqueue } from "@/jobs/queue";

/** Connect Gmail: store the refresh token encrypted, start the watch, queue the 90 day backfill. */
export async function GET(request: NextRequest) {
  const denied = await requireOwner(request);
  if (denied) return denied;
  const back = (q: string) => NextResponse.redirect(new URL(`/settings?gmail=${q}`, request.url));
  const state = request.nextUrl.searchParams.get("state") ?? "";
  const expected = request.cookies.get("bw_oauth_state")?.value ?? "";
  if (!expected || !safeEqual(state, expected)) return back("bad_state");
  const code = request.nextUrl.searchParams.get("code");
  if (!code) return back("denied");
  try {
    await exchangeCode(code);
    const profile = await getProfile();
    await updateSettings({ gmailEmail: profile.emailAddress, gmailHistoryId: profile.historyId });
    if (env.googlePubsubTopic) await startWatch();
    await enqueue("gmail.backfill", {}, { dedupeKey: `backfill:${profile.emailAddress}` });
    await logEvent("gmail.connected", "owner", null, { email: profile.emailAddress, watch: Boolean(env.googlePubsubTopic) });
    const res = back("connected");
    res.cookies.delete("bw_oauth_state");
    return res;
  } catch (err) {
    await logEvent("gmail.connect_failed", "system", null, { error: String(err).slice(0, 300) });
    return back("error");
  }
}
