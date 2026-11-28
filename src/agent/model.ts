import Groq from "groq-sdk";
import { env } from "@/lib/env";
import { sha256 } from "@/lib/crypto";

/**
 * The model never has tools. It only receives text and returns text.
 * A ModelClient can be swapped in tests and in the Trap Pack.
 */
export type ModelClient = {
  name: string;
  complete(req: { system: string; user: string; json: boolean; maxTokens: number }): Promise<string>;
};

let override: ModelClient | null | undefined;

export function setModelClient(client: ModelClient | null | undefined) {
  override = client;
}

let cached: { key: string; client: ModelClient } | undefined;

/** Returns null when no GROQ_API_KEY is set: callers fall back to deterministic code. */
export function getModelClient(): ModelClient | null {
  if (override !== undefined) return override;
  const key = env.groqKey;
  if (!key) return null;
  if (cached?.key === key) return cached.client;
  const groq = new Groq({ apiKey: key, maxRetries: 1, timeout: 20_000 });
  const client: ModelClient = {
    name: `groq:${env.groqModel}`,
    async complete({ system, user, json, maxTokens }) {
      const res = await groq.chat.completions.create({
        model: env.groqModel,
        temperature: 0,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: "json_object" as const } } : {}),
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      });
      return res.choices[0]?.message?.content ?? "";
    },
  };
  cached = { key, client };
  return client;
}

export function inputHash(system: string, user: string): string {
  return sha256(system + "\n---\n" + user).slice(0, 16);
}

export function parseJsonLoose(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
}
