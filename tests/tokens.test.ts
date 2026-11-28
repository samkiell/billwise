import { describe, expect, test } from "vitest";
import { callbackData, parseCallback, resumeCallback, tokenHashFor, verifyApprovalNonce, verifyResumeCallback, USED_TOKEN, newNonce } from "@/approvals/tokens";
import { decrypt, encrypt } from "@/lib/crypto";

const id = "3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e";

describe("approval tokens", () => {
  const expiresAt = new Date(Date.now() + 3600_000);
  const nonce = newNonce();
  const intent = { id, expiresAt, tokenHash: tokenHashFor(id, expiresAt, nonce) };

  test("sign and verify", () => {
    expect(nonce).toHaveLength(16);
    expect(verifyApprovalNonce(intent, nonce)).toBe(true);
  });
  test("tampered nonce is rejected", () => {
    expect(verifyApprovalNonce(intent, nonce.slice(0, 15) + (nonce.endsWith("A") ? "B" : "A"))).toBe(false);
    expect(verifyApprovalNonce(intent, "")).toBe(false);
  });
  test("a token for another intent is rejected", () => {
    expect(verifyApprovalNonce({ ...intent, id: id.replace("3f", "4f") }, nonce)).toBe(false);
  });
  test("expired token is rejected", () => {
    const past = new Date(Date.now() - 1000);
    expect(verifyApprovalNonce({ id, expiresAt: past, tokenHash: tokenHashFor(id, past, nonce) }, nonce)).toBe(false);
  });
  test("a used token is rejected", () => {
    expect(verifyApprovalNonce({ ...intent, tokenHash: USED_TOKEN }, nonce)).toBe(false);
  });
  test("callback data stays under 64 bytes and round-trips", () => {
    const data = callbackData("a", id, nonce);
    expect(Buffer.byteLength(data)).toBeLessThan(64);
    expect(parseCallback(data)).toEqual({ action: "a", idPrefix: id.slice(0, 12), nonce });
    expect(parseCallback("a:'; drop table--:x")).toBeNull();
  });
  test("resume confirm is signed and expires after 10 minutes", () => {
    const now = Date.now();
    const data = resumeCallback(now);
    expect(verifyResumeCallback(data, now + 1000)).toBe(true);
    expect(verifyResumeCallback(data, now + 11 * 60_000)).toBe(false);
    expect(verifyResumeCallback(data.slice(0, -1) + "0", now)).toBe(data.endsWith("0") ? true : false);
  });
});

test("refresh token encryption round-trips and detects tampering", () => {
  const blob = encrypt("1//refresh-token");
  expect(decrypt(blob)).toBe("1//refresh-token");
  const parts = blob.split(".");
  parts[3] = parts[3]!.slice(0, -2) + (parts[3]!.endsWith("AA") ? "BB" : "AA");
  expect(() => decrypt(parts.join("."))).toThrow();
});
