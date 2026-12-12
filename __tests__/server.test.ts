import { AddressInfo } from "node:net";
import { Server } from "node:http";
import { Pool } from "pg";
import { PrimaryWriter } from "../src/cluster";
import { MigrationCheck } from "../src/migrations";
import { parseModel } from "../src/models/load";
import { createAppServer } from "../src/server";

const model = parseModel(
  { name: "Order", fields: { title: { type: "string", required: true } } },
  "models/order.yaml",
);
// No request in these tests reaches the database.
const migrations = { missing: () => Promise.resolve([]) } as unknown as MigrationCheck;

const TOKEN = "s3cret-value";
const TYPENAME = JSON.stringify({ query: "{ __typename }" });

const start = async (token?: string): Promise<{ server: Server; base: string }> => {
  const server = createAppServer(
    [model],
    {} as Pool,
    {} as PrimaryWriter,
    "aws",
    false,
    "test",
    migrations,
    token,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, base: `http://127.0.0.1:${port}` };
};

const post = (base: string, path: string, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: TYPENAME,
  });

describe("createAppServer with ORIGIN_VERIFY_TOKEN", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start(TOKEN)));
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  test("rejects requests without the header", async () => {
    const res = await post(base, "/graphql");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ status: "forbidden" });
  });

  test("rejects a wrong value", async () => {
    expect((await post(base, "/graphql", { "X-Origin-Verify": "" })).status).toBe(403);
    expect((await post(base, "/graphql", { "X-Origin-Verify": "wrong" })).status).toBe(403);
    expect((await post(base, "/graphql", { "X-Origin-Verify": `${TOKEN}x` })).status).toBe(403);
  });

  test("serves GraphQL with the header, also under /api", async () => {
    for (const path of ["/graphql", "/api/graphql"]) {
      const res = await post(base, path, { "X-Origin-Verify": TOKEN });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { __typename: "Query" } });
    }
  });

  test("answers the health endpoints without the header, also under /api", async () => {
    for (const path of ["/", "/healthz", "/readyz", "/api", "/api/", "/api/healthz", "/api/readyz?x=1"]) {
      const res = await fetch(`${base}${path}`);
      expect([path, res.status]).toEqual([path, 200]);
      expect(await res.json()).toEqual({ status: "ok", cloud: "aws", version: "test" });
    }
  });

  test("requires the header on other methods of the health paths", async () => {
    expect((await post(base, "/healthz")).status).toBe(403);
  });

  test("does not treat other paths starting with /api as prefixed", async () => {
    // "/apix/healthz" is not "/healthz", so it needs the header.
    expect((await fetch(`${base}/apix/healthz`)).status).toBe(403);
  });
});

describe("createAppServer without ORIGIN_VERIFY_TOKEN", () => {
  let server: Server;
  let base: string;
  beforeAll(async () => ({ server, base } = await start(undefined)));
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  test("does not check the header", async () => {
    for (const path of ["/graphql", "/api/graphql"]) {
      const res = await post(base, path);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { __typename: "Query" } });
    }
  });
});
