/** Plain-text helpers for untrusted email content. */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  naira: "₦",
};

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

export function emailBody(e: { text?: string; html?: string }): string {
  const text = e.text?.trim();
  if (text) return text;
  return e.html ? htmlToText(e.html) : "";
}

/** "Spotify <no-reply@spotify.com>" -> "no-reply@spotify.com" */
export function senderAddress(from: string): string {
  const m = from.match(/<([^<>]+)>/);
  return (m?.[1] ?? from).trim().toLowerCase();
}

export function senderDomain(from: string): string {
  const addr = senderAddress(from);
  const at = addr.lastIndexOf("@");
  return at >= 0 ? addr.slice(at + 1).replace(/[>\s]/g, "") : "";
}

/** True if domain equals an allowed domain or is a subdomain of it. */
export function domainAllowed(domain: string, allowed: readonly string[]): boolean {
  const d = domain.toLowerCase();
  return allowed.some((a) => {
    const x = a.toLowerCase();
    return d === x || d.endsWith("." + x);
  });
}

export function snippet(text: string, n = 240): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > n ? flat.slice(0, n - 1) + "…" : flat;
}
