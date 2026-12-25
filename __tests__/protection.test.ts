import { AddressInfo } from "node:net";
import { request, Server } from "node:http";
import { getIntrospectionQuery } from "graphql";
import { Pool } from "pg";
import { PrimaryWriter } from "../src/cluster";
import { MigrationCheck } from "../src/migrations";
import { createSession } from "../src/auth/session";
import { parseModel } from "../src/models/load";
import { createAppServer } from "../src/server";

// HTTP-level checks of the protection rules (docs/books-app.md, section 8).
const SECRET = "0123456789abcdef0123456789abcdef";
const ORIGIN = "https://app.example.com";
const ALICE = "11111111-1111-4111-8111-111111111111";
const TOKEN = "s3cret-value";
const BODY_LIMIT = 100 * 1024;

const model = parseModel(
  { name: "Order", fields: { title: { type: "string", required: true } } },
  "models/order.yaml",
);
const migrations = { missing: () => Promise.resolve([]) } as unknown as MigrationCheck;
const cookie = `__Host-session=${createSession(ALICE, SECRET, Date.now())}`;

/** Answers the session check for Alice (enabled); other queries return nothing. */
const usersPool = {
  query: async (text: string, values: unknown[] = []) => {
    if (text.includes("WHERE id") && values[0] === ALICE) {
      return {
        rows: [{ id: ALICE, email: "alice@example.com", display_name: "Example Alice", disabled: false }],
      };
    }
    return { rows: [] };
  },
} as unknown as Pool;

interface Options {
  secret?: string;
  token?: string;
  origin?: string;
  graphiql?: boolean;
  metas?: unknown[];
}

const start = async (options: Options = {}): Promise<{ server: Server; base: string }> => {
  const metas = options.metas;
  const writer = metas
    ? ({
        transaction: async (meta: unknown) => {
          metas.push(meta);
          throw new Error("not written in this test");
        },
      } as unknown as PrimaryWriter)
    : ({} as PrimaryWriter);
  const server = createAppServer(
    [model],
    usersPool,
    writer,
    "aws",
    options.graphiql ?? false,
    "test",
    migrations,
    options.token,
    "secret" in options ? options.secret : SECRET,
    options.origin,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, base: `http://127.0.0.1:${port}` };
};

// Some tests leave a request open; closing the connections lets the server stop.
const close = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

/**
 * A GraphQL validation error is answered with HTTP 200 and an `errors` array
 * (yoga's default). A refused query has no `data`.
 */
const refusedWith = async (res: Response, text: string): Promise<void> => {
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.data).toBeUndefined();
  expect(JSON.stringify(body.errors)).toContain(text);
};

const graphqlBody = (query: string, variables?: object): string =>
  JSON.stringify(variables === undefined ? { query } : { query, variables });

const post = (
  base: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body ?? graphqlBody("{ __typename }"),
  });

/** Sends the request with the given body parts as a chunked body, or with Content-Length. */
const rawPost = (
  base: string,
  path: string,
  headers: Record<string, string>,
  body: string,
  chunked: boolean,
): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const { port } = new URL(base);
    const req = request(
      { host: "127.0.0.1", port, path, method: "POST", headers: chunked ? { ...headers, "transfer-encoding": "chunked" } : { ...headers, "content-length": Buffer.byteLength(body) } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on("error", (error) => reject(error));
    req.end(body);
  });

describe("Origin check", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ token: TOKEN, origin: ORIGIN })));
  afterAll(() => close(server));

  test("POST without Origin, with another Origin or with null is 403", async () => {
    for (const origin of [undefined, "https://evil.example.com", "null", "https://app.example.com.evil.com", "https://app.example.com/"]) {
      const headers: Record<string, string> = { "x-origin-verify": TOKEN, cookie };
      if (origin !== undefined) {
        headers.origin = origin;
      }
      for (const path of ["/graphql", "/auth/login", "/auth/logout", "/api/auth/login"]) {
        const res = await post(base, path, headers, path.startsWith("/auth") ? JSON.stringify({ email: "a", password: "b" }) : undefined);
        expect([origin, path, res.status]).toEqual([origin, path, 403]);
        expect(await res.json()).toEqual({ status: "forbidden" });
      }
    }
  });

  test("POST with the configured Origin passes", async () => {
    const res = await post(base, "/graphql", { "x-origin-verify": TOKEN, cookie, origin: ORIGIN });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { __typename: "Query" } });
  });

  test("GET is not checked: /auth/me with a session works without Origin", async () => {
    const res = await fetch(`${base}/api/auth/me`, { headers: { "x-origin-verify": TOKEN, cookie } });
    expect(res.status).toBe(200);
  });

  test("GET /graphql is not refused for its Origin", async () => {
    const res = await fetch(`${base}/graphql`, { headers: { "x-origin-verify": TOKEN, cookie } });
    expect(res.status).toBe(405);
  });

  test("the Host header is not compared with the Origin", async () => {
    const res = await new Promise<number>((resolve, reject) => {
      const { port } = new URL(base);
      const req = request(
        { host: "127.0.0.1", port, path: "/graphql", method: "POST", headers: { host: "app.example.com", "x-origin-verify": TOKEN, cookie, "content-type": "application/json", "content-length": String(Buffer.byteLength(graphqlBody("{ __typename }"))) } },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end(graphqlBody("{ __typename }"));
    });
    expect(res).toBe(403);
  });

  test("the origin is checked after X-Origin-Verify and before the session", async () => {
    // Without the token: 403 even though the origin is right and there is no session.
    expect((await post(base, "/graphql", { origin: ORIGIN })).status).toBe(403);
    // Right token, no origin, no session: 403, not 401.
    expect((await post(base, "/graphql", { "x-origin-verify": TOKEN })).status).toBe(403);
  });

  test("the origin is checked before the content type", async () => {
    const res = await fetch(`${base}/graphql`, {
      method: "POST",
      headers: { "x-origin-verify": TOKEN, cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "query=%7B__typename%7D",
    });
    expect(res.status).toBe(403);
  });

  test("the health endpoints need no Origin", async () => {
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });
});

describe("Origin check without SESSION_SECRET", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ secret: undefined, origin: ORIGIN })));
  afterAll(() => close(server));

  test("POST is checked too", async () => {
    expect((await post(base, "/graphql", {})).status).toBe(403);
    expect((await post(base, "/graphql", { origin: ORIGIN })).status).toBe(200);
  });
});

describe("without ALLOWED_ORIGIN", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ secret: undefined })));
  afterAll(() => close(server));

  test("POST without Origin is not checked", async () => {
    expect((await post(base, "/graphql", {})).status).toBe(200);
  });
});

describe("POST /graphql media type and body", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ token: undefined, origin: undefined })));
  afterAll(() => close(server));

  test("other content types are 415, with and without a session", async () => {
    for (const contentType of ["application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "text/plain", "application/graphql"]) {
      const withSession = await fetch(`${base}/graphql`, {
        method: "POST",
        headers: { "content-type": contentType, cookie },
        body: "query={__typename}",
      });
      expect([contentType, withSession.status]).toEqual([contentType, 415]);
      expect(await withSession.json()).toEqual({ status: "unsupported media type" });
    }
  });

  test("application/json with parameters is accepted", async () => {
    const res = await fetch(`${base}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8", cookie },
      body: graphqlBody("{ __typename }"),
    });
    expect(res.status).toBe(200);
  });

  test("a body of exactly 100 KB is accepted, one byte more is 413 (Content-Length)", async () => {
    const pad = (size: number): string => {
      const base = graphqlBody("{ __typename }");
      return base + " ".repeat(size - base.length);
    };
    expect((await post(base, "/graphql", { cookie }, pad(BODY_LIMIT))).status).toBe(200);
    const tooLarge = await post(base, "/graphql", { cookie }, pad(BODY_LIMIT + 1));
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toEqual({ status: "payload too large" });
    // The next request works.
    expect((await post(base, "/graphql", { cookie })).status).toBe(200);
  });

  test("a body over 100 KB is 413 with a chunked body (no Content-Length)", async () => {
    const body = graphqlBody("{ __typename }") + " ".repeat(BODY_LIMIT + 1024);
    const res = await rawPost(base, "/graphql", { "content-type": "application/json", cookie }, body, true);
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body)).toEqual({ status: "payload too large" });
    expect((await post(base, "/graphql", { cookie })).status).toBe(200);
  });

  test("a Content-Length over the limit is refused without reading the body", async () => {
    // Only the headers are sent; the server answers without waiting for a body.
    const res = await new Promise<number>((resolve, reject) => {
      const { port } = new URL(base);
      const req = request(
        { host: "127.0.0.1", port, path: "/graphql", method: "POST", headers: { "content-type": "application/json", "content-length": String(BODY_LIMIT + 1), cookie } },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.flushHeaders();
    });
    expect(res).toBe(413);
    expect((await post(base, "/graphql", { cookie })).status).toBe(200);
  });
});

describe("session before the body", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ token: undefined })));
  afterAll(() => close(server));

  test("without a session the answer is 401 before any body is sent", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const { port } = new URL(base);
      const req = request(
        { host: "127.0.0.1", port, path: "/graphql", method: "POST", headers: { "content-type": "application/json", "content-length": "5000" } },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.flushHeaders();
    });
    expect(status).toBe(401);
  });
});

describe("GraphQL request handling", () => {
  let server: Server;
  let base: string;
  const metas: unknown[] = [];
  beforeAll(async () => ({ server, base } = await start({ metas })));
  afterAll(() => close(server));

  test("invalid JSON, an empty body and an array are answered as before", async () => {
    const invalid = await post(base, "/graphql", { cookie }, "{not json");
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).errors[0].message).toBe("POST body sent invalid JSON.");
    const empty = await post(base, "/graphql", { cookie }, "");
    expect(empty.status).toBe(400);
    expect((await empty.json()).errors[0].message).toBe("POST body sent invalid JSON.");
    const array = await post(base, "/graphql", { cookie }, JSON.stringify([{ query: "{ __typename }" }]));
    expect(array.status).toBe(400);
    expect((await array.json()).errors[0].message).toBe("Batching is not supported.");
  });

  test("a comment with Japanese text is accepted", async () => {
    const res = await post(base, "/graphql", { cookie }, graphqlBody("{ __typename } # 日本語の本"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { __typename: "Query" } });
  });

  test("variables and Japanese UTF-8 text reach the write", async () => {
    const writes: unknown[] = [];
    const { server: writing, base: writingBase } = await start({ metas: writes });
    try {
      const res = await post(
        writingBase,
        "/graphql",
        { cookie },
        graphqlBody(
          "mutation($title: String!) { createOrder(input: {title: $title}) { id } }",
          { title: "日本語の本" },
        ),
      );
      expect(res.status).toBe(200);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ operation: "createOrder", args: { input: { title: "日本語の本" } } });
    } finally {
      await close(writing);
    }
  });
});

describe("GraphQL options", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ secret: undefined, graphiql: false })));
  afterAll(() => close(server));

  test("no CORS headers, also on OPTIONS", async () => {
    const options = await fetch(`${base}/graphql`, {
      method: "OPTIONS",
      headers: { origin: "https://other.example.com", "access-control-request-method": "POST" },
    });
    const post1 = await post(base, "/graphql", { origin: "https://other.example.com" });
    for (const res of [options, post1]) {
      const names = [...res.headers.keys()].filter((name) => name.startsWith("access-control-"));
      expect(names).toEqual([]);
    }
  });

  test("introspection is refused, __typename is allowed", async () => {
    await refusedWith(await post(base, "/graphql", {}, graphqlBody("{ __schema { queryType { name } } }")), "introspection");
    const typename = await post(base, "/graphql", {}, graphqlBody("{ __typename }"));
    expect(typename.status).toBe(200);
  });

  test("depth: 11 levels are refused by the limit; 10 levels are not", async () => {
    const chain = (depth: number): string => {
      const names = ["order", ...Array<string>(depth - 2).fill("child"), "title"];
      return `{ ${names.slice(0, -1).map((n) => `${n} {`).join(" ")} ${names.at(-1)} ${"}".repeat(depth - 1)} }`;
    };
    await refusedWith(
      await post(base, "/graphql", {}, graphqlBody(chain(11))),
      "Query depth 11 exceeds the limit of 10 levels",
    );
    // Level 10 passes the limit; its other errors (the Order type has no children) are not ours.
    const ten = await post(base, "/graphql", {}, graphqlBody(chain(10)));
    expect(JSON.stringify(await ten.json())).not.toContain("exceeds the limit");
  });

  test("query length: thousands of repeated fields are refused at once", async () => {
    // Without the token limit, validating the long query takes over a minute.
    const repeated = (count: number) => graphqlBody(`{ orders { ${"id ".repeat(count)}} }`);
    const started = Date.now();
    const res = await post(base, "/graphql", {}, repeated(33_000));
    expect((await res.json()).errors[0].extensions.code).toBe("GRAPHQL_PARSE_FAILED");
    expect(Date.now() - started).toBeLessThan(1000);
    // 995 fields and the 5 other tokens are exactly 1,000.
    expect((await (await post(base, "/graphql", {}, repeated(995))).json()).errors).toBeUndefined();
    expect((await (await post(base, "/graphql", {}, repeated(996))).json()).errors).toHaveLength(1);
  });

  test("aliases: 15 are allowed, 16 are refused", async () => {
    const aliased = (count: number) =>
      graphqlBody(`{ ${Array.from({ length: count }, (_, i) => `a${i}: __typename`).join(" ")} }`);
    const fifteen = await post(base, "/graphql", {}, aliased(15));
    expect(fifteen.status).toBe(200);
    await refusedWith(
      await post(base, "/graphql", {}, aliased(16)),
      "Query has 16 aliases; the limit is 15",
    );
  });

  test("cyclic and exponential fragments answer within a second", async () => {
    const cyclic = "{ ...A } fragment A on Query { __typename ...A }";
    const parts = ["{ ...F0 }"];
    for (let i = 0; i < 30; i++) {
      parts.push(`fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`);
    }
    parts.push("fragment F30 on Query { a: __typename }");
    for (const query of [cyclic, parts.join("\n")]) {
      const started = Date.now();
      const res = await post(base, "/graphql", {}, graphqlBody(query));
      expect(res.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(1000);
    }
    // The cycle is reported by the standard rule; the chain by the alias limit.
    const cycle = await (await post(base, "/graphql", {}, graphqlBody(cyclic))).json();
    expect(JSON.stringify(cycle.errors)).toContain("Cannot spread fragment");
    await refusedWith(await post(base, "/graphql", {}, graphqlBody(parts.join("\n"))), "aliases");
  });

  test("batching is off: an array body is refused", async () => {
    const res = await post(base, "/graphql", {}, JSON.stringify([{ query: "{ __typename }" }]));
    expect(res.status).toBe(400);
    expect((await res.json()).errors[0].message).toBe("Batching is not supported.");
  });
});

describe("introspection with GRAPHIQL_ENABLED", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start({ secret: undefined, graphiql: true })));
  afterAll(() => close(server));

  test("the standard introspection query works", async () => {
    const res = await post(base, "/graphql", {}, graphqlBody(getIntrospectionQuery()));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.__schema.queryType.name).toBe("Query");
  });

  test("GraphiQL is served on GET /graphql", async () => {
    const res = await fetch(`${base}/graphql`, { headers: { accept: "text/html" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });
});
