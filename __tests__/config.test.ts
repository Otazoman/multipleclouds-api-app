import { loadConfig, requireSessionSecret } from "../src/config";

const base = {
  CLOUD_ID: "aws",
  DB_HOST: "db.internal",
  DB_NAME: "appdb",
  DB_USER: "app_api",
  DB_PASSWORD: "secret",
};

describe("loadConfig", () => {
  test("applies defaults", () => {
    const config = loadConfig(base);
    expect(config.port).toBe(8080);
    expect(config.graphiql).toBe(false);
    expect(config.version).toBe("unknown");
    expect(config.db).toMatchObject({ port: 5432, sslMode: "require", poolMax: 4 });
    expect(config.peers).toEqual({});
    expect(config.writes).toEqual({
      ackPeers: 0,
      ackTimeoutMs: 3000,
      primaryRefreshMs: 5000,
    });
  });

  test("reads the origin header value; empty disables the check", () => {
    expect(loadConfig(base).originVerifyToken).toBeUndefined();
    expect(loadConfig({ ...base, ORIGIN_VERIFY_TOKEN: "" }).originVerifyToken).toBeUndefined();
    expect(loadConfig({ ...base, ORIGIN_VERIFY_TOKEN: "abc" }).originVerifyToken).toBe("abc");
  });

  test("reads the version the image was built from", () => {
    expect(loadConfig({ ...base, APP_VERSION: "0123abc" }).version).toBe("0123abc");
  });

  test("reads peers; their settings default to this cloud's database", () => {
    const config = loadConfig({
      ...base,
      DB_SSLMODE: "disable",
      PEER_NODES: "google, azure",
      DB_GOOGLE_HOST: "google.db",
      DB_GOOGLE_PASSWORD: "g",
      DB_AZURE_HOST: "azure.db",
      DB_AZURE_PASSWORD: "z",
      DB_AZURE_USER: "other",
      DB_AZURE_SSLMODE: "require",
    });
    expect(Object.keys(config.peers)).toEqual(["google", "azure"]);
    expect(config.peers.google).toMatchObject({
      host: "google.db",
      port: 5432,
      database: "appdb",
      user: "app_api",
      password: "g",
      sslMode: "disable",
      poolMax: 3,
    });
    expect(config.peers.azure).toMatchObject({ user: "other", sslMode: "require" });
    expect(
      loadConfig({ ...base, PEER_NODES: "google", DB_GOOGLE_HOST: "h", DB_GOOGLE_PASSWORD: "p", DB_PEER_POOL_MAX: "2" })
        .peers.google.poolMax,
    ).toBe(2);
    expect(config.writes.ackPeers).toBe(1);
  });

  test("rejects invalid peer settings", () => {
    const peer = { PEER_NODES: "google", DB_GOOGLE_HOST: "h", DB_GOOGLE_PASSWORD: "p" };
    expect(() => loadConfig({ ...base, PEER_NODES: "google" })).toThrow(
      "DB_GOOGLE_HOST",
    );
    expect(() => loadConfig({ ...base, ...peer, PEER_NODES: "aws" })).toThrow(
      "PEER_NODES",
    );
    expect(() => loadConfig({ ...base, ...peer, PEER_NODES: "google,google" })).toThrow(
      "PEER_NODES",
    );
    expect(() => loadConfig({ ...base, ...peer, PEER_NODES: "Google" })).toThrow(
      "PEER_NODES",
    );
    expect(() => loadConfig({ ...base, ...peer, WRITE_ACK_PEERS: "2" })).toThrow(
      "WRITE_ACK_PEERS",
    );
    expect(loadConfig({ ...base, ...peer, WRITE_ACK_PEERS: "0" }).writes.ackPeers).toBe(0);
  });

  test.each(["DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD", "CLOUD_ID"])(
    "fails without %s",
    (name) => {
      expect(() => loadConfig({ ...base, [name]: "" })).toThrow(name);
    },
  );

  test("rejects invalid values", () => {
    expect(() => loadConfig({ ...base, CLOUD_ID: "AWS" })).toThrow("CLOUD_ID");
    expect(() => loadConfig({ ...base, DB_SSLMODE: "prefer" })).toThrow("DB_SSLMODE");
    expect(() => loadConfig({ ...base, PORT: "0" })).toThrow("PORT");
  });

  test("applies the replication check limits", () => {
    expect(loadConfig(base).replicationCheck).toEqual({
      maxSlotWalBytes: 1073741824,
      maxReceiveDelayMinutes: 10,
    });
    expect(
      loadConfig({
        ...base,
        REPLICATION_MAX_SLOT_WAL_BYTES: "2048",
        REPLICATION_MAX_RECEIVE_DELAY_MINUTES: "3",
      }).replicationCheck,
    ).toEqual({ maxSlotWalBytes: 2048, maxReceiveDelayMinutes: 3 });
    expect(() => loadConfig({ ...base, REPLICATION_MAX_SLOT_WAL_BYTES: "-1" })).toThrow(
      "REPLICATION_MAX_SLOT_WAL_BYTES",
    );
    expect(() => loadConfig({ ...base, REPLICATION_MAX_RECEIVE_DELAY_MINUTES: "0.5" })).toThrow(
      "REPLICATION_MAX_RECEIVE_DELAY_MINUTES",
    );
  });
});

describe("SESSION_SECRET", () => {
  const KEY = "0123456789abcdef0123456789abcdef";

  test("is optional; empty counts as unset", () => {
    expect(loadConfig(base).sessionSecret).toBeUndefined();
    expect(loadConfig({ ...base, SESSION_SECRET: "" }).sessionSecret).toBeUndefined();
    expect(loadConfig({ ...base, SESSION_SECRET: KEY }).sessionSecret).toBe(KEY);
  });

  test("must be at least 32 bytes, and the error does not show the value", () => {
    const short = "abc123";
    expect(() => loadConfig({ ...base, SESSION_SECRET: short })).toThrow(
      "Environment variable SESSION_SECRET must be at least 32 bytes",
    );
    try {
      loadConfig({ ...base, SESSION_SECRET: short });
    } catch (error) {
      expect((error as Error).message).not.toContain(short);
    }
    // 32 bytes of UTF-8 (16 two-byte characters) are enough.
    expect(loadConfig({ ...base, SESSION_SECRET: "é".repeat(16) }).sessionSecret).toBeDefined();
    expect(() => loadConfig({ ...base, SESSION_SECRET: "é".repeat(15) })).toThrow("SESSION_SECRET");
  });

  test("requireSessionSecret: missing without GraphiQL names the variable", () => {
    expect(() => requireSessionSecret({ sessionSecret: undefined, graphiql: false })).toThrow(
      "SESSION_SECRET is required",
    );
  });

  test("requireSessionSecret: missing with GraphiQL warns and continues", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(() => requireSessionSecret({ sessionSecret: undefined, graphiql: true })).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("SESSION_SECRET is not set"));
    } finally {
      warn.mockRestore();
    }
  });

  test("requireSessionSecret: set is always fine", () => {
    expect(() => requireSessionSecret({ sessionSecret: KEY, graphiql: false })).not.toThrow();
    expect(() => requireSessionSecret({ sessionSecret: KEY, graphiql: true })).not.toThrow();
  });

  test("loadConfig alone does not require the key (prune and replication-check)", () => {
    expect(() => loadConfig(base)).not.toThrow();
  });
});

describe("ALLOWED_ORIGIN", () => {
  test("is optional; empty counts as unset", () => {
    expect(loadConfig(base).allowedOrigin).toBeUndefined();
    expect(loadConfig({ ...base, ALLOWED_ORIGIN: "" }).allowedOrigin).toBeUndefined();
  });

  test("accepts an http or https origin", () => {
    expect(loadConfig({ ...base, ALLOWED_ORIGIN: "https://app.example.com" }).allowedOrigin).toBe(
      "https://app.example.com",
    );
    expect(loadConfig({ ...base, ALLOWED_ORIGIN: "http://localhost:3000" }).allowedOrigin).toBe(
      "http://localhost:3000",
    );
  });

  test.each([
    "https://app.example.com/",
    "https://app.example.com/path",
    "https://app.example.com?x=1",
    "https://APP.example.com",
    "app.example.com",
    "ftp://app.example.com",
    "null",
    " https://app.example.com",
    "https://user@app.example.com",
  ])("refuses %j at startup", (value) => {
    expect(() => loadConfig({ ...base, ALLOWED_ORIGIN: value })).toThrow("ALLOWED_ORIGIN");
  });
});
