import { CONFIG } from "./config";

const encoder = new TextEncoder();

export interface Session {
  sessionId: string;
  name: string;
  issuedAt: number;
}

export class ConfigError extends Error {}

export function requireSecrets(env: Env): { secret: string; password: string } {
  if (!env.TOKEN_SECRET || !env.ROOM_PASSWORD) {
    throw new ConfigError("TOKEN_SECRET and ROOM_PASSWORD must be set");
  }
  return { secret: env.TOKEN_SECRET, password: env.ROOM_PASSWORD };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array | null {
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Signing key depends on the room password, so changing the password invalidates every token. */
function signingKey(env: Env): Promise<CryptoKey> {
  const { secret, password } = requireSecrets(env);
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`${secret}\u0000${password}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function issueToken(env: Env, session: Session): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(session)));
  const signature = await crypto.subtle.sign("HMAC", await signingKey(env), encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifyToken(env: Env, token: string): Promise<Session | null> {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const sigBytes = fromBase64Url(signature);
  if (!sigBytes) return null;
  const valid = await crypto.subtle.verify("HMAC", await signingKey(env), sigBytes, encoder.encode(payload));
  if (!valid) return null;
  try {
    const data: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)!));
    if (
      typeof data === "object" && data !== null &&
      typeof (data as Session).sessionId === "string" &&
      typeof (data as Session).name === "string" &&
      typeof (data as Session).issuedAt === "number"
    ) {
      const { sessionId, name, issuedAt } = data as Session;
      return { sessionId, name, issuedAt };
    }
  } catch {
    // fall through
  }
  return null;
}

/** Constant-time string comparison (hashing first hides length differences). */
export async function secretEquals(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** Trim, collapse whitespace, drop control and bidi-override characters; null if empty or too long. */
export function normalizeName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw
    .replace(/[\p{Cc}‪-‮⁦-⁩]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  const length = [...name].length;
  return length >= 1 && length <= CONFIG.nameMaxLength ? name : null;
}
