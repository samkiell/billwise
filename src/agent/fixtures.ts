import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { env } from "@/lib/env";
import { addDays, todayWAT } from "@/lib/format";
import { randomToken } from "@/lib/crypto";
import type { InboundEmail } from "./types";

/**
 * Fixtures mode (D13): fixture emails go through the exact same pipeline as Gmail.
 * Dates in fixtures are templates so the demo always looks current:
 *   {{date:+4}} -> 2026-12-02     {{long:+4}} -> 2 December 2026     {{now}} -> ISO timestamp
 */
export const fixtureSchema = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string().optional(),
  subject: z.string(),
  date: z.string(),
  text: z.string().default(""),
  html: z.string().optional(),
  expected: z.object({
    outcome: z.enum(["create_intent", "flag", "ignore", "update_bill"]),
    flags: z.array(z.string()).default([]),
    after: z.string().optional(),
  }),
});
export type Fixture = z.infer<typeof fixtureSchema>;

export function renderTemplate(s: string, today = todayWAT()): string {
  return s
    .replace(/\{\{now\}\}/g, new Date().toISOString())
    .replace(/\{\{date:([+-]\d+)\}\}/g, (_, n: string) => addDays(today, Number(n)))
    .replace(/\{\{long:([+-]\d+)\}\}/g, (_, n: string) => {
      const d = new Date(addDays(today, Number(n)) + "T12:00:00Z");
      return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    });
}

export function fixturesDir(dir = env.fixturesDir): string {
  return resolve(/* turbopackIgnore: true */ process.cwd(), dir);
}

export function listFixtures(dir?: string): string[] {
  return readdirSync(fixturesDir(dir))
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .sort();
}

export function loadFixture(name: string, dir?: string): Fixture {
  if (!/^[a-z0-9-]+$/i.test(name)) throw new Error(`Bad fixture name: ${name}`);
  const raw = readFileSync(join(fixturesDir(dir), `${name}.json`), "utf8");
  return fixtureSchema.parse(JSON.parse(raw));
}

export function fixtureToEmail(f: Fixture, opts: { unique?: boolean } = {}): InboundEmail {
  return {
    id: opts.unique === false ? `fixture:${f.id}` : `fixture:${f.id}:${randomToken(6)}`,
    source: "fixture",
    from: f.from,
    to: f.to,
    subject: renderTemplate(f.subject),
    date: renderTemplate(f.date),
    text: renderTemplate(f.text),
    html: f.html ? renderTemplate(f.html) : undefined,
  };
}
