import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30000,
    hookTimeout: 60000,
    env: {
      APPROVAL_SECRET: "test-approval-secret-0123456789abcdef",
      SESSION_SECRET: "test-session-secret-0123456789abcdef",
      INBOX_SOURCE: "fixtures",
      GROQ_API_KEY: "",
      TELEGRAM_BOT_TOKEN: "",
      PAYSTACK_SECRET_KEY: "",
      APP_URL: "http://localhost:3000",
      OWNER_EMAIL: "owner@example.com",
    },
  },
});
