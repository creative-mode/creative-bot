// GitHub webhook signature (x-hub-signature-256): HMAC SHA-256 of the raw body, compared in constant time.

import { createHmac, timingSafeEqual } from "node:crypto";

const PREFIX = "sha256=";

export function sign(secret: string, body: string): string {
  return PREFIX + createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

/** `body` must be the raw request text, read before any parsing. */
export function verifySignature(secret: string, body: string, header: string | null): boolean {
  if (!header || !header.startsWith(PREFIX)) return false;
  const expected = Buffer.from(sign(secret, body), "utf8");
  const received = Buffer.from(header, "utf8");
  // timingSafeEqual throws on different lengths; the length itself is not secret.
  return expected.length === received.length && timingSafeEqual(expected, received);
}
