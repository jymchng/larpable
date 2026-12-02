/**
 * API-key / bearer-token input handling (PRD 05 §6.3).
 *
 * The key is validated on the main thread, handed to the vault once, and never shown again: the
 * UI only ever displays {@link maskSecret}'s output.
 */

export type ApiKeyValidation = { ok: true; secret: string } | { ok: false; reason: string };

export const MIN_API_KEY_LENGTH = 8;
export const MAX_API_KEY_LENGTH = 4096;

/** Values people paste from documentation instead of their key. Compared case-insensitively. */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^<[^>]*>$/, // <YOUR_API_KEY>
  /^\{\{?[^}]*\}?\}$/, // {{token}}
  /^\$\{?[a-z_][a-z0-9_]*\}?$/i, // $API_KEY / ${API_KEY}
  /^(your|my|insert|enter|paste)[-_.]?.*(key|token|secret)([-_.]?here)?$/i,
  /^(api|access|auth|bearer|secret|personal)?[-_.]?(key|token|secret)[-_.]?(here)?$/i,
  /^(changeme|change[-_]me|placeholder|example|redacted|undefined|null|none|test|password)\d*$/i,
  /^(.)\1+$/, // xxxxxxxx, ********, ........
];

/**
 * Normalize and validate a pasted key: trimmed; 8–4096 characters; printable ASCII with no
 * whitespace or control characters inside (it must survive as an HTTP header value); not an
 * obvious placeholder. Reasons never echo the input.
 */
export function validateApiKeyInput(secret: unknown): ApiKeyValidation {
  if (typeof secret !== "string") return { ok: false, reason: "Enter the key." };
  const value = secret.trim();
  if (value === "") return { ok: false, reason: "Enter the key." };
  if (/^bearer\s/i.test(value) || /^token\s/i.test(value)) {
    return { ok: false, reason: "Paste only the key itself, without the \"Bearer\" or \"token\" prefix." };
  }
  if (/[\s]/.test(value)) return { ok: false, reason: "The key must not contain spaces or line breaks." };
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) return { ok: false, reason: "The key contains control characters." };
  if (/[^\x21-\x7e]/.test(value)) {
    return { ok: false, reason: "The key contains characters that cannot be sent in an HTTP header." };
  }
  if (value.length < MIN_API_KEY_LENGTH) {
    return { ok: false, reason: `The key is too short (at least ${String(MIN_API_KEY_LENGTH)} characters).` };
  }
  if (value.length > MAX_API_KEY_LENGTH) {
    return { ok: false, reason: `The key is too long (at most ${String(MAX_API_KEY_LENGTH)} characters).` };
  }
  if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value))) {
    return { ok: false, reason: "That looks like a placeholder, not a real key." };
  }
  return { ok: true, secret: value };
}

/**
 * A display form that reveals at most the last four characters, and only for keys long enough
 * (≥ 16) that four characters leave plenty unknown. Shorter keys are a fixed run of dots so the
 * mask does not leak the length either.
 */
export function maskSecret(secret: string): string {
  if (secret.length >= 16) return `••••${secret.slice(-4)}`;
  return "••••••••";
}

/** RFC 9110 `token`: what an auth scheme or a header name may consist of. */
const TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

export function isHeaderToken(value: string): boolean {
  return TOKEN.test(value);
}

/** `Bearer <secret>`, or the bare secret when the scheme is empty (e.g. an `X-API-Key` header). */
export function buildAuthorizationHeaderValue(scheme: string | undefined, secret: string): string {
  const s = scheme?.trim() ?? "";
  if (s === "") return secret;
  if (!isHeaderToken(s)) throw new Error("Invalid authentication scheme.");
  return `${s} ${secret}`;
}
