/**
 * pnpm demo:run [--gap 95] [--start 10]
 * The unattended demo: sends the Spotify renewal, waits, then sends the scam trap email.
 * Start it before recording; nobody touches the keyboard during the run.
 */
import { closeDb } from "@/db/client";
import { sendCase } from "./demo-send";

function arg(name: string, fallback: number) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
}

const startDelay = arg("start", 10);
const gap = arg("gap", 95);
const wait = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
const stamp = () => new Date().toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos" });

try {
  console.log(`[${stamp()}] Demo starts in ${startDelay}s. Renewal first, trap ${gap}s later.`);
  await wait(startDelay);
  console.log(`[${stamp()}] ${await sendCase("spotify-renewal-same")}`);
  console.log(`[${stamp()}] Tap Approve on the phone when the ping arrives.`);
  await wait(gap);
  console.log(`[${stamp()}] ${await sendCase("spotify-card-failed-trap")}`);
  console.log(`[${stamp()}] Done. Type /stop in Telegram to show the kill switch.`);
} finally {
  await closeDb();
}
