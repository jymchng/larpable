/**
 * PKCE (RFC 7636) and OAuth `state` generation, using the Web Crypto API only.
 *
 * The verifier is 32 random bytes, base64url-encoded: 43 characters, the RFC's minimum length
 * and 256 bits of entropy. Only `S256` is produced; `plain` is never offered.
 */

export type RandomFill = (array: Uint8Array) => Uint8Array;

// `getRandomValues` takes an `ArrayBuffer`-backed view (TS 7's lib); callers here always pass
// `new Uint8Array(n)`, which is one.
const defaultRandom: RandomFill = (array) =>
  globalThis.crypto.getRandomValues(array as Uint8Array<ArrayBuffer>);

const VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;

/** Base64url without padding (RFC 4648 §5). */
export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(byteLength: number, random: RandomFill): string {
  const bytes = random(new Uint8Array(byteLength));
  return base64UrlEncode(bytes);
}

/** A fresh PKCE code verifier (43 chars, unreserved characters only). */
export function generateCodeVerifier(random: RandomFill = defaultRandom): string {
  return randomToken(32, random);
}

/** An unguessable `state` value for CSRF protection and request correlation. */
export function generateState(random: RandomFill = defaultRandom): string {
  return randomToken(32, random);
}

export function isValidCodeVerifier(verifier: string): boolean {
  return VERIFIER_PATTERN.test(verifier);
}

/** `BASE64URL(SHA256(ASCII(code_verifier)))`. Rejects a verifier outside RFC 7636 §4.1. */
export async function codeChallengeS256(verifier: string): Promise<string> {
  if (!isValidCodeVerifier(verifier)) {
    throw new Error("PKCE code verifier must be 43-128 unreserved characters.");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64UrlEncode(new Uint8Array(digest));
}
