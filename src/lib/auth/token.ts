export const SESSION_COOKIE_NAME = "p2a_session";

export type ActorRole = "admin" | "customer";

export interface AuthActor {
  role: ActorRole;
  actorId: string;
  displayName: string;
  scopedSessionId?: string;
}

export interface SessionTokenPayload extends AuthActor {
  iat: number;
  exp: number;
}

const DEFAULT_DEV_SECRET = "p2a-dev-insecure-default-secret-change-in-production";

export function isAuthEnabled(): boolean {
  return process.env.STUDIO_AUTH_ENABLED?.trim().toLowerCase() === "true";
}

export function getAuthSecret(): string {
  return process.env.STUDIO_AUTH_SECRET?.trim() || DEFAULT_DEV_SECRET;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeUtf8Base64Url(text: string): string {
  return bytesToBase64Url(new TextEncoder().encode(text));
}

function decodeUtf8Base64Url(input: string): string {
  return new TextDecoder().decode(base64UrlToBytes(input));
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signSessionToken(
  actor: AuthActor,
  ttlSeconds = 60 * 60 * 24,
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    role: actor.role,
    actorId: actor.actorId,
    displayName: actor.displayName,
    ...(actor.scopedSessionId ? { scopedSessionId: actor.scopedSessionId } : {}),
    iat: nowSec,
    exp: nowSec + Math.max(60, Math.floor(ttlSeconds)),
  };

  const payloadB64 = encodeUtf8Base64Url(JSON.stringify(payload));
  const key = await importHmacKey(getAuthSecret());
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payloadB64),
  );
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuffer));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
): Promise<SessionTokenPayload | null> {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await importHmacKey(getAuthSecret());
    const sigBytes = base64UrlToBytes(sigB64);
    const sigCopy = new Uint8Array(sigBytes.length);
    sigCopy.set(sigBytes);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      sigCopy,
      new TextEncoder().encode(payloadB64),
    );
    if (!valid) return null;

    const parsed = JSON.parse(decodeUtf8Base64Url(payloadB64)) as Partial<SessionTokenPayload>;
    if (
      (parsed.role !== "admin" && parsed.role !== "customer") ||
      typeof parsed.actorId !== "string" ||
      typeof parsed.displayName !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) return null;

    if (parsed.role === "customer" && !parsed.scopedSessionId) {
      return null;
    }

    return parsed as SessionTokenPayload;
  } catch {
    return null;
  }
}

export function parseCookieHeader(
  cookieHeader: string | null | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) return null;
  const segments = cookieHeader.split(";");
  for (const seg of segments) {
    const idx = seg.indexOf("=");
    if (idx <= 0) continue;
    const key = seg.slice(0, idx).trim();
    if (key === cookieName) {
      const rawVal = seg.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}
