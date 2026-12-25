import { AddressInfo } from "node:net";
import { Server } from "node:http";
import { Pool } from "pg";
import { PrimaryWriter } from "../src/cluster";
import { MigrationCheck } from "../src/migrations";
import { checkPasswordLength, dummyHash, hashPassword, verifyPassword } from "../src/auth/password";
import { createSession, readSession, readSessionCookie } from "../src/auth/session";
import { parseModel } from "../src/models/load";
import { createAppServer } from "../src/server";

const SECRET = "0123456789abcdef0123456789abcdef";
const OTHER_SECRET = "fedcba9876543210fedcba9876543210";
const PASSWORD = "correct horse battery";
const NOW = Date.UTC(2027, 0, 1);
const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const TOKEN = "s3cret-value";

describe("passwords", () => {
  test("hash round trip, in the documented format", async () => {
    const stored = await hashPassword(PASSWORD);
    expect(stored).toMatch(/^scrypt\$N=16384\$r=8\$p=5\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    await expect(verifyPassword(PASSWORD, stored)).resolves.toBe(true);
    await expect(hashPassword(PASSWORD)).resolves.not.toBe(stored);
  });

  test("a wrong password does not verify", async () => {
    const stored = await hashPassword(PASSWORD);
    await expect(verifyPassword("correct horse batterY", stored)).resolves.toBe(false);
  });

  test("passwords are compared after NFKC normalization", async () => {
    const stored = await hashPassword("ｃｏｒｒｅｃｔ horse battery");
    await expect(verifyPassword("correct horse battery", stored)).resolves.toBe(true);
  });

  test.each([
    "scrypt$N=3$r=8$p=5$AAAAAAAAAAAAAAAAAAAAAA$" + "A".repeat(43),
    "scrypt$N=16384$r=8$p=5$short$" + "A".repeat(43),
    "scrypt$N=16384$r=8$p=5$" + "A".repeat(22) + "$" + "A".repeat(42),
    "scrypt$N=262144$r=8$p=5$" + "A".repeat(22) + "$" + "A".repeat(43),
    "scrypt$N=16384$r=9$p=5$" + "A".repeat(22) + "$" + "A".repeat(43),
    "scrypt$N=16384$r=8$p=0$" + "A".repeat(22) + "$" + "A".repeat(43),
    "scrypt$N=16384$r=8$p=5$" + "A".repeat(22) + "$" + "A".repeat(43) + "\n",
    "argon2$N=16384$r=8$p=5$" + "A".repeat(22) + "$" + "A".repeat(43),
    "",
  ])("a malformed stored value does not verify: %j", async (stored) => {
    await expect(verifyPassword(PASSWORD, stored)).resolves.toBe(false);
  });

  test("the dummy hash has the current parameters and never matches", async () => {
    const dummy = await dummyHash();
    expect(dummy.startsWith("scrypt$N=16384$r=8$p=5$")).toBe(true);
    await expect(verifyPassword("", dummy)).resolves.toBe(false);
    await expect(verifyPassword(PASSWORD, dummy)).resolves.toBe(false);
  });

  test("length is 12 to 128 characters, counted as code points", async () => {
    expect(checkPasswordLength("a".repeat(11))).toBe(false);
    expect(checkPasswordLength("a".repeat(12))).toBe(true);
    expect(checkPasswordLength("a".repeat(128))).toBe(true);
    expect(checkPasswordLength("a".repeat(129))).toBe(false);
    expect(checkPasswordLength("😀".repeat(12))).toBe(true);
    expect(checkPasswordLength("😀".repeat(11))).toBe(false);
    await expect(hashPassword("a".repeat(11))).rejects.toThrow("12 to 128");
  });
});

describe("sessions", () => {
  const cookie = createSession(ALICE, SECRET, NOW);
  const [payload, mac] = cookie.split(".");

  test("a fresh session returns the user id", () => {
    expect(readSession(cookie, SECRET, NOW)).toBe(ALICE);
    expect(readSession(cookie, SECRET, NOW + 7 * 3600 * 1000)).toBe(ALICE);
  });

  test("a changed payload is refused", () => {
    const other = Buffer.from(JSON.stringify({ sub: BOB, exp: 2_000_000_000 })).toString("base64url");
    expect(readSession(`${other}.${mac}`, SECRET, NOW)).toBeNull();
  });

  test("a changed MAC is refused", () => {
    const flipped = mac.slice(0, -1) + (mac.endsWith("A") ? "B" : "A");
    expect(readSession(`${payload}.${flipped}`, SECRET, NOW)).toBeNull();
    expect(readSession(`${payload}.`, SECRET, NOW)).toBeNull();
  });

  test("another secret is refused", () => {
    expect(readSession(cookie, OTHER_SECRET, NOW)).toBeNull();
  });

  test("a session signed by a cloud whose clock is ahead is accepted", () => {
    expect(readSession(cookie, SECRET, NOW - 60 * 1000)).toBe(ALICE);
  });

  test("an expired session is refused", () => {
    expect(readSession(cookie, SECRET, NOW + 8 * 3600 * 1000)).toBeNull();
    expect(readSession(cookie, SECRET, NOW + 9 * 3600 * 1000)).toBeNull();
  });

  test("garbage is refused", () => {
    for (const value of [undefined, "", "abc", "a.b.c", ".", "....", "%%%.%%%"]) {
      expect(readSession(value, SECRET, NOW)).toBeNull();
    }
  });

  test("reads the session cookie from a Cookie header", () => {
    expect(readSessionCookie(`theme=dark; __Host-session=${cookie}; x=1`)).toBe(cookie);
    expect(readSessionCookie("__Host-session2=x")).toBeUndefined();
    expect(readSessionCookie(undefined)).toBeUndefined();
  });
});

// ---- HTTP -------------------------------------------------------------

const model = parseModel(
  { name: "Order", fields: { title: { type: "string", required: true } } },
  "models/order.yaml",
);
const migrations = { missing: () => Promise.resolve([]) } as unknown as MigrationCheck;

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  disabled: boolean;
  password_hash: string;
}

/** Pool answering the two user queries from `users`; `down` makes every query fail. */
const usersPool = (users: UserRow[], down = false) =>
  ({
    query: async (text: string, values: unknown[] = []) => {
      if (down) {
        throw new Error("connection refused");
      }
      if (text.includes("WHERE email")) {
        return { rows: users.filter((u) => u.email === values[0]) };
      }
      if (text.includes("WHERE id")) {
        return { rows: users.filter((u) => u.id === values[0]) };
      }
      throw new Error(`unexpected query: ${text}`);
    },
  }) as unknown as Pool;

/** Writer that records the meta of each write and then fails the write. */
const recordingWriter = (metas: unknown[]) =>
  ({
    transaction: async (meta: unknown) => {
      metas.push(meta);
      throw new Error("not written in this test");
    },
  }) as unknown as PrimaryWriter;

let users: UserRow[];
let aliceCookie: string;
let bobCookie: string;

beforeAll(async () => {
  users = [
    {
      id: ALICE,
      email: "alice@example.com",
      display_name: "Example Alice",
      disabled: false,
      password_hash: await hashPassword(PASSWORD),
    },
    {
      id: BOB,
      email: "bob@example.com",
      display_name: "Example Bob",
      disabled: true,
      password_hash: await hashPassword(PASSWORD),
    },
  ];
  aliceCookie = `__Host-session=${createSession(ALICE, SECRET, Date.now())}`;
  bobCookie = `__Host-session=${createSession(BOB, SECRET, Date.now())}`;
}, 30_000);

const start = async (opts: {
  secret?: string | null;
  token?: string;
  pool?: Pool;
  metas?: unknown[];
}): Promise<{ server: Server; base: string }> => {
  const server = createAppServer(
    [model],
    opts.pool ?? usersPool(users),
    opts.metas ? recordingWriter(opts.metas) : ({} as PrimaryWriter),
    "aws",
    false,
    "test",
    migrations,
    opts.token,
    opts.secret === null ? undefined : (opts.secret ?? SECRET),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, base: `http://127.0.0.1:${port}` };
};

const json = (body: unknown): string => JSON.stringify(body);

const login = (base: string, path: string, email: string, password: string) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: json({ email, password }),
  });

const graphql = (base: string, path: string, cookie?: string, method = "POST") =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: method === "POST" ? json({ query: "{ __typename }" }) : undefined,
  });

describe("login", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({})));
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  test("success returns the user and a session cookie with the attributes", async () => {
    const res = await login(base, "/auth/login", "  Alice@Example.COM ", PASSWORD);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      user: { id: ALICE, email: "alice@example.com", displayName: "Example Alice" },
    });
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(
      /^__Host-session=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+; Path=\/; HttpOnly; Secure; SameSite=Strict$/,
    );
  });

  test("the cookie from the login works on /auth/me and /graphql", async () => {
    const res = await login(base, "/api/auth/login", "alice@example.com", PASSWORD);
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    const me = await fetch(`${base}/api/auth/me`, { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      user: { id: ALICE, email: "alice@example.com", displayName: "Example Alice" },
    });
    expect((await graphql(base, "/api/graphql", cookie)).status).toBe(200);
  });

  test("unknown user, wrong password and disabled user get the same answer", async () => {
    const answers = [
      await login(base, "/auth/login", "nobody@example.com", PASSWORD),
      await login(base, "/auth/login", "alice@example.com", "wrong password here"),
      await login(base, "/auth/login", "bob@example.com", PASSWORD),
      await login(base, "/auth/login", "alice@example.com", "short"),
      await login(base, "/auth/login", "alice@example.com", "x".repeat(3000)),
    ];
    for (const res of answers) {
      expect(res.status).toBe(401);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    const bodies = await Promise.all(answers.map((res) => res.text()));
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0])).toEqual({
      errors: [{ message: "Invalid email or password", extensions: { code: "INVALID_CREDENTIALS" } }],
    });
  });

  test("bad input is 400 BAD_USER_INPUT", async () => {
    const bodies = [
      "not json",
      "[]",
      json({ email: "alice@example.com" }),
      json({ email: 1, password: PASSWORD }),
      json({ email: "alice@example.com", password: null }),
    ];
    for (const body of bodies) {
      const res = await fetch(`${base}/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(res.status).toBe(400);
      expect((await res.json()).errors[0].extensions.code).toBe("BAD_USER_INPUT");
    }
  });

  test("the wrong content type is 415", async () => {
    const res = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "email=alice%40example.com&password=x",
    });
    expect(res.status).toBe(415);
  });

  test("a body over 4 KB is 413", async () => {
    const res = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: json({ email: "alice@example.com", password: "x".repeat(5000) }),
    });
    expect(res.status).toBe(413);
    // The server stays up for the next request.
    expect((await login(base, "/auth/login", "alice@example.com", PASSWORD)).status).toBe(200);
  });

  test("wrong methods are 405 with Allow; unknown /auth paths are 404", async () => {
    const get = await fetch(`${base}/auth/login`);
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
    const post = await fetch(`${base}/auth/me`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");
    expect((await fetch(`${base}/auth/nope`)).status).toBe(404);
  });

  test("logout is 204 and clears the cookie", async () => {
    const res = await fetch(`${base}/auth/logout`, { method: "POST" });
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBe(
      "__Host-session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
    );
  });

  test("me without a valid cookie is 401 UNAUTHENTICATED", async () => {
    for (const cookie of [undefined, "__Host-session=garbage", bobCookie]) {
      const res = await fetch(`${base}/auth/me`, { headers: cookie ? { cookie } : {} });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        errors: [{ message: "Not logged in", extensions: { code: "UNAUTHENTICATED" } }],
      });
    }
  });
});

describe("GraphQL with SESSION_SECRET", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ token: TOKEN })));
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  const withToken = (cookie?: string) => ({
    "x-origin-verify": TOKEN,
    ...(cookie ? { cookie } : {}),
  });

  test("401 without a cookie, with a bad cookie and for a disabled user", async () => {
    for (const cookie of [undefined, "__Host-session=bad.value", bobCookie]) {
      const res = await fetch(`${base}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", ...withToken(cookie) },
        body: json({ query: "{ __typename }" }),
      });
      expect(res.status).toBe(401);
      expect((await res.json()).errors[0].extensions.code).toBe("UNAUTHENTICATED");
    }
  });

  test("200 with a session, also under /api", async () => {
    for (const path of ["/graphql", "/api/graphql"]) {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...withToken(aliceCookie) },
        body: json({ query: "{ __typename }" }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { __typename: "Query" } });
    }
  });

  test("405 for other methods on /graphql, even with a session", async () => {
    const res = await fetch(`${base}/graphql?query=%7B__typename%7D`, {
      headers: withToken(aliceCookie),
    });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  test("other paths: 401 without a session, 404 with one (default deny)", async () => {
    expect((await fetch(`${base}/other`, { method: "POST", headers: withToken() })).status).toBe(401);
    const res = await fetch(`${base}/other`, { method: "POST", headers: withToken(aliceCookie) });
    expect(res.status).toBe(404);
  });

  test("the origin header is checked before anything else", async () => {
    expect((await graphql(base, "/graphql", aliceCookie)).status).toBe(403);
    expect((await fetch(`${base}/auth/login`, { method: "POST" })).status).toBe(403);
    expect((await fetch(`${base}/api/auth/me`)).status).toBe(403);
  });

  test("the health endpoints need no session", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
  });

  test("a database failure in the session check is 503, with no details", async () => {
    const { server: down, base: downBase } = await start({ token: TOKEN, pool: usersPool(users, true) });
    try {
      const errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
      const res = await fetch(`${downBase}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie, "x-origin-verify": TOKEN },
        body: json({ query: "{ __typename }" }),
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ status: "unavailable" });
      expect(errorSpy).toHaveBeenCalledWith("Session check failed:", "connection refused");
      errorSpy.mockRestore();
    } finally {
      await new Promise((resolve) => down.close(resolve));
    }
  });
});

describe("actor of a write", () => {
  test("the session user is the actor of every write", async () => {
    const metas: unknown[] = [];
    const { server, base } = await start({ metas });
    try {
      const cookie = `__Host-session=${createSession(ALICE, SECRET, Date.now())}`;
      await fetch(`${base}/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: json({ query: 'mutation { createOrder(input: {title: "x"}) { id } }' }),
      });
      expect(metas).toHaveLength(1);
      expect(metas[0]).toMatchObject({ operation: "createOrder", actor: ALICE });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("without SESSION_SECRET", () => {
  test("/auth is not served and GraphQL needs no session", async () => {
    const { server, base } = await start({ secret: null });
    try {
      expect((await login(base, "/auth/login", "alice@example.com", PASSWORD)).status).toBe(404);
      expect((await graphql(base, "/graphql")).status).toBe(200);
      expect((await graphql(base, "/graphql", undefined, "GET")).status).toBe(200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
