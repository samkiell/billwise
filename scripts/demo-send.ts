/**
 * pnpm demo:send <case>
 *   fixtures mode: queue the fixture email through the real pipeline (the worker picks it up).
 *   gmail mode:    send it to the owner inbox from a test sender you control (SMTP), so it
 *                  arrives through Gmail push like any other email.
 */
import nodemailer from "nodemailer";
import { closeDb } from "@/db/client";
import { env } from "@/lib/env";
import { fixtureToEmail, listFixtures, loadFixture } from "@/agent/fixtures";
import { queueFixture } from "@/web/demo";

export async function sendCase(name: string): Promise<string> {
  if (env.inboxSource === "fixtures") {
    const r = await queueFixture(name);
    if (!r.queued) return `${name} was already queued as ${r.messageId} (duplicate), not queued again`;
    return `queued ${name} as ${r.messageId} (job ${r.jobId})${r.paused ? " — agent is paused, resume it or the worker will not pick this up" : ""}`;
  }
  const fx = loadFixture(name);
  const email = fixtureToEmail(fx);
  const trap = fx.expected.outcome === "flag";
  const smtp = (trap ? process.env.DEMO_TRAP_SMTP_URL : undefined) || process.env.DEMO_SMTP_URL;
  const from = (trap ? process.env.DEMO_TRAP_FROM : undefined) || process.env.DEMO_FROM;
  const to = process.env.DEMO_TO;
  if (!smtp || !from || !to) {
    throw new Error("Gmail mode needs DEMO_SMTP_URL, DEMO_FROM and DEMO_TO (and DEMO_TRAP_SMTP_URL / DEMO_TRAP_FROM for a lookalike sender).");
  }
  const transport = nodemailer.createTransport(smtp);
  await transport.sendMail({ from, to, subject: email.subject, text: email.text || undefined, html: email.html });
  return `sent ${name} from ${from} to ${to}`;
}

const isMain = process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/demo-send.ts");
if (isMain) {
  const name = process.argv[2];
  if (!name) {
    console.log("Usage: pnpm demo:send <case>\nCases:\n  " + listFixtures().join("\n  "));
    process.exit(1);
  }
  try {
    console.log(await sendCase(name));
  } finally {
    await closeDb();
  }
}
