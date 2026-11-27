import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { decide, type Mail } from "./policy";

export type Intent = { id: string; bill: string; due: string; amount: number; state: string; reason: string; expires: number; channel: string };
export type Event = { id: number; at: string; kind: string; reason: string; subject: string };
export class Store {
  readonly db: DatabaseSync;
  constructor(path = process.env.BILLWISE_DB ?? ".billwise/state.db") {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS intents (
        id TEXT PRIMARY KEY, bill TEXT NOT NULL, due TEXT NOT NULL, amount INTEGER NOT NULL,
        state TEXT NOT NULL, reason TEXT NOT NULL, expires INTEGER NOT NULL, channel TEXT NOT NULL,
        month TEXT, UNIQUE(bill,due,channel)
      );
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL, subject TEXT NOT NULL);
      CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'append only'); END;
      CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'append only'); END;
    `);
  }

  transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  get(key: string) {
    return (this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  set(key: string, value: string) {
    this.db.prepare("INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  log(kind: string, reason: string, subject = "") {
    this.db.prepare("INSERT INTO audit(at,kind,reason,subject) VALUES (?,?,?,?)").run(new Date().toISOString(), kind, reason, subject);
  }

  paused() { return this.get("paused") === "1"; }

  pause(value: boolean, actor: string) {
    this.transaction(() => {
      this.set("paused", value ? "1" : "0");
      this.log(value ? "paused" : "resumed", actor);
    });
  }

  ingest(mail: Mail, facts: unknown, channel: "fixture" | "gmail") {
    return this.transaction(() => {
      if (this.paused()) return { outcome: "ignore", reason: "paused" };
      if (!this.db.prepare("INSERT OR IGNORE INTO messages VALUES (?)").run(channel + ":" + mail.id).changes) return { outcome: "ignore", reason: "duplicate_message" };
      const decision = decide(mail, facts, new Date().toISOString().slice(0, 10));
      if (decision.outcome !== "intent") {
        this.log(decision.outcome, decision.reason, decision.bill ?? "Inbox notice");
        return decision;
      }
      const id = randomBytes(9).toString("base64url");
      const result = this.db.prepare("INSERT INTO intents VALUES (?,?,?,?,?,?,?,?,NULL) ON CONFLICT(bill,due,channel) DO NOTHING")
        .run(id, decision.bill, decision.due, decision.amount, "pending", decision.reason, Date.now() + 86400000, channel);
      if (!result.changes) {
        this.log("ignore", "duplicate_cycle", decision.bill);
        return { outcome: "ignore", reason: "duplicate_cycle" };
      }
      this.log("intent", decision.reason, decision.bill);
      return { ...decision, id };
    });
  }

  decide(id: string, approve: boolean, actor: string) {
    return this.transaction(() => {
      if (approve && this.paused()) return false;
      const changed = this.db.prepare("UPDATE intents SET state = ? WHERE id = ? AND state = 'pending' AND expires > ?")
        .run(approve ? "approved" : "rejected", id, Date.now()).changes;
      if (changed) this.log(approve ? "approved" : "rejected", actor, id);
      return Boolean(changed);
    });
  }

  claim(id: string) {
    return this.transaction(() => {
      if (this.paused()) return;
      const intent = this.db.prepare("SELECT * FROM intents WHERE id = ? AND state = 'approved'").get(id) as Intent | undefined;
      if (!intent) return;
      const month = new Intl.DateTimeFormat("sv-SE", {timeZone: "Africa/Lagos", year: "numeric", month: "2-digit"}).format(new Date());
      const { total } = this.db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM intents WHERE month = ? AND channel = ? AND state IN ('processing','paid','review')").get(month, intent.channel) as { total: number };
      if (intent.expires <= Date.now() || intent.amount > 2500000 || total + intent.amount > 6000000) {
        this.db.prepare("UPDATE intents SET state = 'blocked' WHERE id = ?").run(id);
        this.log("blocked", intent.expires <= Date.now() ? "approval_expired" : "spending_cap", id);
        return;
      }
      this.db.prepare("UPDATE intents SET state = 'processing', month = ? WHERE id = ?").run(month, id);
      this.log("processing", intent.channel, id);
      return intent;
    });
  }

  finish(id: string, state: "paid" | "failed" | "review", reason: string) {
    this.transaction(() => {
      if (this.db.prepare("UPDATE intents SET state = ? WHERE id = ? AND state = 'processing'").run(state, id).changes) this.log(state, reason, id);
    });
  }

  uncertainPayments() {
    // Leave time for an active dispatch to finish before recovering an interrupted worker.
    return this.db.prepare(`
      SELECT intents.* FROM intents
      WHERE channel = 'gmail' AND state IN ('processing','review')
        AND id IN (SELECT subject FROM audit WHERE kind = 'processing' AND at < ?)
      ORDER BY rowid
    `).all(new Date(Date.now() - 60000).toISOString()) as unknown as Intent[];
  }

  reconcile(id: string, state: "paid" | "failed") {
    this.transaction(() => {
      const changed = this.db.prepare("UPDATE intents SET state = ? WHERE id = ? AND state IN ('processing','review')").run(state, id).changes;
      if (changed) this.log(state, "paystack_test_verified", id);
    });
  }

  snapshot() {
    return {
      paused: this.paused(), heartbeat: this.get("heartbeat"), lastPoll: this.get("last_poll_success"), source: process.env.INBOX_SOURCE ?? "fixtures",
      intents: this.db.prepare("SELECT id,bill,due,amount,CASE WHEN state='pending' AND expires <= ? THEN 'expired' ELSE state END AS state,reason,expires,channel FROM intents ORDER BY rowid DESC").all(Date.now()) as unknown as Intent[],
      events: this.db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT 100").all() as unknown as Event[],
    };
  }
}
