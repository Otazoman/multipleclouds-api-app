import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Session cookies (docs/books-app.md, section 6.6). The server keeps no
 * session table: the cookie holds the user id and the expiry, signed with
 * HMAC-SHA256 under SESSION_SECRET. Format:
 * base64url(JSON {sub, exp}) + "." + base64url(HMAC(secret, "session.v1." + payload))
 */

export const SESSION_COOKIE = "__Host-session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const MAC_CONTEXT = "session.v1.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const mac = (secret: string, payload: string): Buffer =>
  createHmac("sha256", secret).update(MAC_CONTEXT + payload).digest();

/** A cookie value for the user, valid for 8 hours from `now` (milliseconds). */
export const createSession = (userId: string, secret: string, now: number): string => {
  const claims = { sub: userId, exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${mac(secret, payload).toString("base64url")}`;
};

/** The user id of a valid, unexpired session, or null. */
export const readSession = (value: string | undefined, secret: string, now: number): string | null => {
  if (!value) {
    return null;
  }
  const parts = value.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [payload, tag] = parts;
  // Check the MAC before the payload is parsed.
  const expected = mac(secret, payload);
  const given = Buffer.from(tag, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null) {
    return null;
  }
  const { sub, exp } = claims as { sub?: unknown; exp?: unknown };
  if (typeof sub !== "string" || !UUID.test(sub)) {
    return null;
  }
  // No upper bound: the clock of the cloud that signed it may be ahead.
  if (typeof exp !== "number" || !Number.isSafeInteger(exp) || exp <= now / 1000) {
    return null;
  }
  return sub;
};

/** The session value from a Cookie request header, if present. */
export const readSessionCookie = (header: string | undefined): string | undefined => {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === SESSION_COOKIE) {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
};

const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Strict";

export const sessionSetCookie = (value: string): string =>
  `${SESSION_COOKIE}=${value}; ${ATTRIBUTES}`;

export const sessionClearCookie = (): string =>
  `${SESSION_COOKIE}=; ${ATTRIBUTES}; Max-Age=0`;
