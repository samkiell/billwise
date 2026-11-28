/** Typed, lazy access to environment variables. Nothing here throws at import time. */
export const env = {
  get appUrl() {
    return (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  },
  get inboxSource(): "gmail" | "fixtures" {
    return process.env.INBOX_SOURCE === "gmail" ? "gmail" : "fixtures";
  },
  get fixturesDir() {
    return process.env.FIXTURES_DIR || "tests/fixtures/emails";
  },
  get ownerEmail() {
    return process.env.OWNER_EMAIL || "owner@example.com";
  },
  get groqKey() {
    return process.env.GROQ_API_KEY || "";
  },
  get groqModel() {
    return process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
  },
  get telegramToken() {
    return process.env.TELEGRAM_BOT_TOKEN || "";
  },
  get telegramOwnerChatId() {
    return process.env.TELEGRAM_OWNER_CHAT_ID || "";
  },
  get paystackSecret() {
    return process.env.PAYSTACK_SECRET_KEY || "";
  },
  get gmailPushToken() {
    return process.env.GMAIL_PUSH_TOKEN || "";
  },
  get googleClientId() {
    return process.env.GOOGLE_CLIENT_ID || "";
  },
  get googleClientSecret() {
    return process.env.GOOGLE_CLIENT_SECRET || "";
  },
  get googleRedirectUri() {
    return process.env.GOOGLE_REDIRECT_URI || `${env.appUrl}/api/gmail/oauth/callback`;
  },
  get googlePubsubTopic() {
    return process.env.GOOGLE_PUBSUB_TOPIC || "";
  },
};

export function requireSecret(name: "SESSION_SECRET" | "APPROVAL_SECRET"): string {
  const value = process.env[name];
  if (!value || value.length < 32) throw new Error(`${name} must be set to 32+ random characters.`);
  return value;
}
