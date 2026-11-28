import { Api } from "grammy";
import { env } from "@/lib/env";

export type Button = { text: string; data: string };
export type Keyboard = Button[][];

/**
 * Billwise only ever messages the owner's chat (TELEGRAM_OWNER_CHAT_ID).
 * The web app and the worker both use this to send and edit messages.
 */
export type Notifier = {
  kind: "telegram" | "recorder" | "disabled";
  send(text: string, keyboard?: Keyboard): Promise<number | null>;
  edit(messageId: number, text: string, keyboard?: Keyboard): Promise<void>;
};

function markup(keyboard?: Keyboard) {
  return {
    inline_keyboard: (keyboard ?? []).map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))),
  };
}

export class TelegramNotifier implements Notifier {
  kind = "telegram" as const;
  private api: Api;
  constructor(
    token: string,
    private chatId: string,
  ) {
    this.api = new Api(token);
  }
  async send(text: string, keyboard?: Keyboard) {
    const msg = await this.api.sendMessage(this.chatId, text, {
      reply_markup: markup(keyboard),
      link_preview_options: { is_disabled: true },
    });
    return msg.message_id;
  }
  async edit(messageId: number, text: string, keyboard?: Keyboard) {
    try {
      await this.api.editMessageText(this.chatId, messageId, text, {
        reply_markup: markup(keyboard),
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      // "message is not modified" is harmless.
      if (!String(err).includes("not modified")) throw err;
    }
  }
}

export type RecordedMessage = { id: number; text: string; keyboard?: Keyboard; edits: { text: string; keyboard?: Keyboard }[] };

/** Records messages instead of sending them. Used in tests and the Trap Pack. */
export class RecorderNotifier implements Notifier {
  kind = "recorder" as const;
  messages: RecordedMessage[] = [];
  private next = 1;
  async send(text: string, keyboard?: Keyboard) {
    const id = this.next++;
    this.messages.push({ id, text, keyboard, edits: [] });
    return id;
  }
  async edit(messageId: number, text: string, keyboard?: Keyboard) {
    this.messages.find((m) => m.id === messageId)?.edits.push({ text, keyboard });
  }
  current(messageId: number) {
    const m = this.messages.find((x) => x.id === messageId);
    return m ? (m.edits.at(-1)?.text ?? m.text) : undefined;
  }
}

class DisabledNotifier implements Notifier {
  kind = "disabled" as const;
  async send(text: string) {
    console.log("[telegram disabled]", text.replace(/\n/g, " | "));
    return null;
  }
  async edit() {}
}

let override: Notifier | undefined;
let cached: { key: string; notifier: Notifier } | undefined;

export function setNotifier(n: Notifier | undefined) {
  override = n;
}

export function getNotifier(): Notifier {
  if (override) return override;
  const token = env.telegramToken;
  const chat = env.telegramOwnerChatId;
  const key = `${token}:${chat}`;
  if (cached?.key === key) return cached.notifier;
  const notifier = token && chat ? new TelegramNotifier(token, chat) : new DisabledNotifier();
  cached = { key, notifier };
  return notifier;
}
