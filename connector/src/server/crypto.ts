// Random tokens, hashes and PKCE. Tokens are random 32-byte values; only their SHA-256 hashes are
// stored, so a copy of the table cannot be replayed as credentials.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const b64url = (b: Buffer) => b.toString("base64url");
export const newToken = (prefix: string) => `${prefix}_${b64url(randomBytes(32))}`;
export const newId = () => b64url(randomBytes(12));
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const sha256b64url = (s: string) => b64url(createHash("sha256").update(s).digest());

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// RFC 7636: verifier is 43-128 characters of [A-Z a-z 0-9 - . _ ~].
export const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
export const PKCE_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/; // base64url SHA-256, no padding

export function pkceOk(verifier: string, challenge: string): boolean {
  return PKCE_VERIFIER.test(verifier) && safeEqual(sha256b64url(verifier), challenge);
}

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: sha256b64url(verifier) };
}
