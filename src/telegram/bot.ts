import { Bot, InlineKeyboard, type Context } from "grammy";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { bills, paymentIntents } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { humanAge, ageSeconds, naira, shortDate, timeWAT } from "@/lib/format";
import { getSettings, setPaused } from "@/lib/settings";
import { env } from "@/lib/env";
import { approveIntent, rejectIntent } from "@/approvals/approve";
import { capsFor, findIntentByPrefix, getIntentWithBill, reissueToken } from "@/approvals/intents";
import { parseCallback, resumeCallback, verifyResumeCallback } from "@/approvals/tokens";
import { sendDigest } from "@/agent/maintenance";
import { readHeartbeat } from "@/monitor/heartbeat";
import { queueDepth } from "@/jobs/queue";
import { approvalKeyboard, approvalText, billLabel, changeNote, overCapKeyboard, reviewLink, templates } from "./messages";

function toInline(rows: { text: string; data: string }[][]) {
  const kb = new InlineKeyboard();
  rows.forEach((row, i) => {
    row.forEach((b) => kb.text(b.text, b.data));
    if (i < rows.length - 1) kb.row();
  });
  return kb;
}

/**
 * grammY bot, long polling in the worker. Only TELEGRAM_OWNER_CHAT_ID can use it.
 * Free text never approves (D11): only signed button taps do.
 */
export function createBot(token: string, ownerChatId: string): Bot {
  const bot = new Bot(token);

  // Owner-only. Every other chat is ignored (no reply) and logged.
  bot.use(async (ctx, next) => {
    const chatId = String(ctx.chat?.id ?? ctx.from?.id ?? "");
    if (chatId !== ownerChatId) {
      await logEvent("telegram.unknown_chat", "system", null, { chatId, username: ctx.from?.username ?? null });
      console.log(`[telegram] ignored chat ${chatId}. Put your chat id in TELEGRAM_OWNER_CHAT_ID.`);
      return;
    }
    await next();
  });

  bot.command("start", (ctx) => ctx.reply("Billwise is connected. Approval requests arrive here. Commands: /status /pending /stop /resume /caps /digest"));

  bot.command("status", async (ctx) => {
    const [s, hb, depth] = await Promise.all([getSettings(), readHeartbeat(), queueDepth()]);
    const pending = await getDb().select({ id: paymentIntents.id }).from(paymentIntents).where(eq(paymentIntents.status, "pending"));
    await ctx.reply(
      [
        s.agentPaused ? "Billwise is paused. Nothing will run." : "Billwise is running.",
        `Heartbeat: ${humanAge(ageSeconds(hb?.at))}`,
        `Last Gmail check: ${humanAge(ageSeconds(hb?.lastPollAt))}`,
        `Queue: ${depth} job(s). Pending approvals: ${pending.length}.`,
      ].join("\n"),
    );
  });

  bot.command("pending", async (ctx) => {
    const rows = await getDb()
      .select({ intent: paymentIntents, bill: bills })
      .from(paymentIntents)
      .innerJoin(bills, eq(bills.id, paymentIntents.billId))
      .where(eq(paymentIntents.status, "pending"));
    if (!rows.length) return void (await ctx.reply("No approvals pending."));
    for (const { intent, bill } of rows) {
      // Fresh buttons: the old message's buttons stop working.
      const nonce = await reissueToken(intent);
      if (!nonce) continue;
      const caps = await capsFor(bill);
      const msg = await ctx.reply(approvalText(intent, bill, changeNote(intent, bill.expectedAmountKobo, "email"), caps.perBillKobo), {
        reply_markup: toInline(approvalKeyboard(intent.id, nonce)),
      });
      await getDb().update(paymentIntents).set({ telegramMessageId: msg.message_id }).where(eq(paymentIntents.id, intent.id));
    }
  });

  bot.command("stop", async (ctx) => {
    await setPaused(true, "telegram");
    await ctx.reply(templates.paused());
  });

  bot.command("resume", async (ctx) => {
    await ctx.reply(templates.resumeAsk(), { reply_markup: new InlineKeyboard().text("Confirm", resumeCallback()) });
  });

  bot.command("caps", async (ctx) => {
    const s = await getSettings();
    const caps = await capsFor({ capKobo: null });
    await ctx.reply(`Per bill: ${naira(s.perBillCapKobo)}. Monthly: ${naira(s.monthlyCapKobo)}. Spent this month: ${naira(caps.monthSpentKobo)}.`);
  });

  bot.command("digest", async (ctx) => {
    await ctx.replyWithChatAction("typing");
    await sendDigest("command");
  });

  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    if (data.startsWith("z:")) {
      if (!verifyResumeCallback(data)) return void (await ctx.answerCallbackQuery({ text: "This confirm button expired. Send /resume again." }));
      await setPaused(false, "telegram");
      await ctx.answerCallbackQuery({ text: "Resumed" });
      await ctx.editMessageText(templates.resumed());
      return;
    }
    const parsed = parseCallback(data);
    if (!parsed) return void (await ctx.answerCallbackQuery({ text: "Unknown button" }));
    const intent = await findIntentByPrefix(parsed.idPrefix);
    if (!intent) return void (await ctx.answerCallbackQuery({ text: "Request not found" }));

    if (parsed.action === "d") return details(ctx, intent.id);

    if (parsed.action === "a" || parsed.action === "c") {
      const r = await approveIntent({ intentId: intent.id, via: "telegram", nonce: parsed.nonce, confirmOverCap: parsed.action === "c" });
      if (r.ok) return void (await ctx.answerCallbackQuery({ text: "Approved" }));
      if (r.reason === "needs_over_cap_confirm") {
        await ctx.answerCallbackQuery({ text: "Over cap: confirm again" });
        await ctx.editMessageReplyMarkup({ reply_markup: toInline(overCapKeyboard(intent.id, parsed.nonce!)) });
        return;
      }
      return void (await answerFailure(ctx, r.reason, r.intent?.approvedVia ?? null));
    }
    if (parsed.action === "r") {
      const r = await rejectIntent({ intentId: intent.id, via: "telegram", nonce: parsed.nonce });
      if (r.ok) return void (await ctx.answerCallbackQuery({ text: "Rejected" }));
      return void (await answerFailure(ctx, r.reason, r.intent?.approvedVia ?? null));
    }
  });

  bot.on("message:text", async (ctx) => {
    await logEvent("telegram.free_text_ignored", "owner", null, { length: ctx.message.text.length });
    await ctx.reply(templates.freeText());
  });

  bot.catch(async (err) => {
    console.error("[telegram] handler error", err.message);
    await logEvent("telegram.error", "system", null, { error: String(err.message).slice(0, 300) }).catch(() => undefined);
  });

  return bot;
}

async function answerFailure(ctx: Context, reason: string, via: string | null) {
  const text: Record<string, string> = {
    invalid_token: "This button is no longer valid. Send /pending for fresh buttons.",
    paused: templates.pausedApprove(),
    expired: templates.expired(),
    already_decided: via === "web" ? "Already handled on web." : "Already handled.",
    not_found: "Request not found.",
  };
  await ctx.answerCallbackQuery({ text: text[reason] ?? "Not possible", show_alert: reason === "paused" });
  if (reason === "expired") await ctx.editMessageText(templates.expired()).catch(() => undefined);
}

async function details(ctx: Context, intentId: string) {
  const row = await getIntentWithBill(intentId);
  if (!row) return void (await ctx.answerCallbackQuery({ text: "Not found" }));
  const { intent, bill } = row;
  await ctx.answerCallbackQuery();
  await ctx.reply(
    [
      `${billLabel(bill)}: ${naira(intent.amountKobo)}, due ${shortDate(intent.dueDate)}`,
      `Expected: ${naira(bill.expectedAmountKobo)}. Flags: ${intent.riskFlags.length ? intent.riskFlags.join(", ") : "none"}`,
      `Status: ${intent.status}. Expires ${timeWAT(intent.expiresAt)} WAT.`,
      `Paid via Paystack test mode only after you tap Approve.`,
      `Full trace: ${reviewLink(`/approvals#${intent.id}`)}`,
    ].join("\n"),
  );
}

export async function setBotCommands(bot: Bot) {
  await bot.api.setMyCommands([
    { command: "status", description: "Agent state, heartbeat and queue" },
    { command: "pending", description: "Resend pending approvals with fresh buttons" },
    { command: "stop", description: "Pause Billwise now (kill switch)" },
    { command: "resume", description: "Turn Billwise back on (asks to confirm)" },
    { command: "caps", description: "Spending caps and month spend" },
    { command: "digest", description: "Weekly summary now" },
  ]);
}

export function telegramConfigured() {
  return Boolean(env.telegramToken && env.telegramOwnerChatId);
}

