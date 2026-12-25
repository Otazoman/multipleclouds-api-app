import { IncomingMessage, ServerResponse } from "node:http";
import { Pool } from "pg";
import { checkPasswordLength, dummyHash, verifyPassword } from "./password";
import { createSession, readSession, readSessionCookie, sessionClearCookie, sessionSetCookie } from "./session";
import { findByEmail, findById, UserRecord } from "./users";

/**
 * Login endpoints (docs/books-app.md, sections 6.5 and 6.7). Served under
 * /auth and /api/auth. Every response carries `cache-control: no-store`.
 */

/** Login bodies are small: an email and a password. */
const LOGIN_BODY_LIMIT = 4 * 1024;
const INVALID_CREDENTIALS = "Invalid email or password";

export interface AuthOptions {
  pool: Pool;
  sessionSecret: string;
  now: () => number;
}

const send = (
  res: ServerResponse,
  status: number,
  body?: object,
  headers: Record<string, string> = {},
): void => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  res.writeHead(status, {
    "cache-control": "no-store",
    ...(payload === undefined ? {} : { "content-type": "application/json" }),
    ...headers,
  });
  res.end(payload);
};

const graphqlError = (message: string, code: string): object => ({
  errors: [{ message, extensions: { code } }],
});

const unauthenticated = (res: ServerResponse): void =>
  send(res, 401, graphqlError("Not logged in", "UNAUTHENTICATED"));

const unavailable = (res: ServerResponse, error: unknown, what: string): void => {
  // The message only: never the request, the cookie or the email.
  console.error(`${what} failed:`, (error as Error).message);
  send(res, 503, { status: "unavailable" });
};

const publicUser = (user: UserRecord): object => ({
  id: user.id,
  email: user.email,
  displayName: user.displayName,
});

/** The user of the session cookie, if the session is valid and the user is enabled. Throws on database errors. */
export const authenticate = async (
  pool: Pool,
  sessionSecret: string,
  cookieHeader: string | undefined,
  now: number,
): Promise<UserRecord | null> => {
  const userId = readSession(readSessionCookie(cookieHeader), sessionSecret, now);
  if (userId === null) {
    return null;
  }
  const user = await findById(pool, userId);
  return user && !user.disabled ? user : null;
};

const isJsonContentType = (header: string | undefined): boolean =>
  (header ?? "").split(";")[0].trim().toLowerCase() === "application/json";

class BodyTooLarge extends Error {}

/** Reads the body, stopping as soon as it exceeds the limit. */
const readBody = (req: IncomingMessage, limit: number): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = (): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", reject);
    };
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limit) {
        cleanup();
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => {
      cleanup();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", reject);
  });

const login = async (req: IncomingMessage, res: ServerResponse, options: AuthOptions): Promise<void> => {
  if (!isJsonContentType(req.headers["content-type"])) {
    send(res, 415, { status: "unsupported media type" });
    return;
  }
  let raw: string;
  try {
    raw = await readBody(req, LOGIN_BODY_LIMIT);
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      // Connection: close ends the request; the rest of the body is dropped.
      send(res, 413, { status: "payload too large" }, { connection: "close" });
      return;
    }
    throw error;
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    body = undefined;
  }
  const fields = typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
  if (typeof fields.email !== "string" || typeof fields.password !== "string") {
    send(res, 400, graphqlError("Body must be JSON with string fields email and password", "BAD_USER_INPUT"));
    return;
  }
  const email = fields.email.trim().toLowerCase();
  const password = fields.password;

  let user: Awaited<ReturnType<typeof findByEmail>>;
  try {
    user = await findByEmail(options.pool, email);
  } catch (error) {
    unavailable(res, error, "Login");
    return;
  }
  // Every failure runs one scrypt, so the answer does not show which check failed.
  const stored = user ? user.passwordHash : await dummyHash();
  const matches = await verifyPassword(password, stored);
  if (!user || user.disabled || !matches || !checkPasswordLength(password)) {
    send(res, 401, graphqlError(INVALID_CREDENTIALS, "INVALID_CREDENTIALS"));
    return;
  }
  const session = createSession(user.id, options.sessionSecret, options.now());
  send(res, 200, { user: publicUser(user) }, { "set-cookie": sessionSetCookie(session) });
};

const me = async (req: IncomingMessage, res: ServerResponse, options: AuthOptions): Promise<void> => {
  let user: UserRecord | null;
  try {
    user = await authenticate(options.pool, options.sessionSecret, req.headers.cookie, options.now());
  } catch (error) {
    unavailable(res, error, "Session check");
    return;
  }
  if (!user) {
    unauthenticated(res);
    return;
  }
  send(res, 200, { user: publicUser(user) });
};

/** Answers a request whose path is /auth/... (path without query string). */
export const handleAuth = async (
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  options: AuthOptions,
): Promise<void> => {
  const routes: Record<string, string> = {
    "/auth/login": "POST",
    "/auth/logout": "POST",
    "/auth/me": "GET",
  };
  const allowed = routes[path];
  if (allowed === undefined) {
    send(res, 404, { status: "not found" });
    return;
  }
  if (req.method !== allowed) {
    send(res, 405, { status: "method not allowed" }, { allow: allowed });
    return;
  }
  if (path === "/auth/login") {
    await login(req, res, options);
  } else if (path === "/auth/logout") {
    send(res, 204, undefined, { "set-cookie": sessionClearCookie() });
  } else {
    await me(req, res, options);
  }
};

/** Used by the server for an error it did not expect: no details to the client. */
export const sendInternalError = (res: ServerResponse): void => {
  if (!res.headersSent) {
    send(res, 500, { status: "error" });
  }
};
