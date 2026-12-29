import { Pool } from "pg";
import {
  findReplicationProblems,
  main,
  readReplicationHealth,
  ReplicationHealthRow,
} from "../src/replication-check";

const limits = { maxSlotWalBytes: 1000, maxReceiveDelayMinutes: 10 };
const now = new Date("2026-12-06T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

const slot = (overrides: Partial<ReplicationHealthRow> = {}): ReplicationHealthRow => ({
  kind: "slot",
  name: "mc_sub_aws_to_google",
  active: true,
  wal_status: "reserved",
  retained_wal_bytes: "100",
  enabled: null,
  worker_running: null,
  last_msg_receipt_time: null,
  ...overrides,
});

const subscription = (overrides: Partial<ReplicationHealthRow> = {}): ReplicationHealthRow => ({
  kind: "subscription",
  name: "mc_sub_google_to_aws",
  active: null,
  wal_status: null,
  retained_wal_bytes: null,
  enabled: true,
  worker_running: true,
  last_msg_receipt_time: minutesAgo(1),
  ...overrides,
});

describe("findReplicationProblems", () => {
  test("reports nothing for healthy slots and subscriptions", () => {
    expect(findReplicationProblems([slot(), subscription()], limits, now)).toEqual([]);
  });

  test("reports nothing without slots or subscriptions (single node)", () => {
    expect(findReplicationProblems([], limits, now)).toEqual([]);
  });

  test("reports an inactive slot", () => {
    expect(findReplicationProblems([slot({ active: false })], limits, now)).toEqual([
      "slot mc_sub_aws_to_google is not active",
    ]);
  });

  test.each(["lost", "unreserved"])("reports a slot with wal_status %s", (walStatus) => {
    expect(findReplicationProblems([slot({ wal_status: walStatus })], limits, now)).toEqual([
      `slot mc_sub_aws_to_google has wal_status ${walStatus}`,
    ]);
  });

  test("accepts retained WAL up to the limit and reports more", () => {
    expect(findReplicationProblems([slot({ retained_wal_bytes: "1000" })], limits, now)).toEqual([]);
    expect(findReplicationProblems([slot({ retained_wal_bytes: "1001" })], limits, now)).toEqual([
      "slot mc_sub_aws_to_google retains 1001 bytes of WAL (max 1000)",
    ]);
  });

  test("treats missing retained WAL as zero", () => {
    expect(findReplicationProblems([slot({ retained_wal_bytes: null })], limits, now)).toEqual([]);
  });

  test("reports a disabled subscription", () => {
    expect(findReplicationProblems([subscription({ enabled: false })], limits, now)).toEqual([
      "subscription mc_sub_google_to_aws is disabled",
    ]);
  });

  test("reports a subscription without an apply worker", () => {
    expect(findReplicationProblems([subscription({ worker_running: false })], limits, now)).toEqual([
      "subscription mc_sub_google_to_aws has no apply worker running",
    ]);
  });

  test("reports a subscription that never received a message", () => {
    expect(
      findReplicationProblems([subscription({ last_msg_receipt_time: null })], limits, now),
    ).toEqual(["subscription mc_sub_google_to_aws has never received a message"]);
  });

  test("accepts a message exactly at the delay limit and reports an older one", () => {
    expect(
      findReplicationProblems([subscription({ last_msg_receipt_time: minutesAgo(10) })], limits, now),
    ).toEqual([]);
    expect(
      findReplicationProblems([subscription({ last_msg_receipt_time: minutesAgo(12.5) })], limits, now),
    ).toEqual([
      "subscription mc_sub_google_to_aws last received a message 12 minutes ago (max 10)",
    ]);
  });

  test("reports every problem, slots first, in row order", () => {
    const problems = findReplicationProblems(
      [slot({ active: false, wal_status: "lost" }), subscription({ enabled: false, worker_running: false })],
      limits,
      now,
    );
    expect(problems).toEqual([
      "slot mc_sub_aws_to_google is not active",
      "slot mc_sub_aws_to_google has wal_status lost",
      "subscription mc_sub_google_to_aws is disabled",
      "subscription mc_sub_google_to_aws has no apply worker running",
    ]);
  });
});

/** Pool whose query answers `rows`; records the queries and whether it was ended. */
const fakePool = (result: { rows: unknown[] } | Error) => {
  const queries: string[] = [];
  let ended = 0;
  const pool = {
    query: async (text: string) => {
      queries.push(text);
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },
    end: async () => {
      ended += 1;
    },
  };
  return { pool: pool as unknown as Pool, queries, ended: () => ended };
};

describe("readReplicationHealth", () => {
  test("calls the health function and returns its rows", async () => {
    const rows = [slot(), subscription()];
    const { pool, queries } = fakePool({ rows });
    await expect(readReplicationHealth(pool)).resolves.toEqual(rows);
    expect(queries).toEqual(["SELECT * FROM ops.replication_health()"]);
  });
});

describe("main", () => {
  const env = { CLOUD_ID: "aws", DB_HOST: "db.internal", DB_NAME: "appdb", DB_USER: "app_api", DB_PASSWORD: "x" };
  let savedEnv: NodeJS.ProcessEnv;
  let logs: string[];
  let errors: string[];
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    // main() reads the clock; the fixtures are relative to `now`.
    jest.useFakeTimers({ now, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    savedEnv = { ...process.env };
    Object.assign(process.env, env);
    logs = [];
    errors = [];
    logSpy = jest.spyOn(console, "log").mockImplementation((line: string) => logs.push(line));
    errorSpy = jest.spyOn(console, "error").mockImplementation((line: string) => errors.push(line));
  });

  afterEach(() => {
    jest.useRealTimers();
    process.env = savedEnv;
    process.exitCode = undefined;
    logSpy.mockRestore();
    errorSpy.mockRestore();
    jest.restoreAllMocks();
  });

  /** Makes createPool return `pool` for the next main() call. */
  const usePool = (pool: Pool) => {
    jest.spyOn(require("../src/db"), "createPool").mockReturnValue(pool);
  };

  test("logs a summary and keeps the exit code when healthy, then ends the pool", async () => {
    const { pool, queries, ended } = fakePool({ rows: [slot(), subscription()] });
    usePool(pool);
    await main();
    expect(queries).toEqual(["SELECT * FROM ops.replication_health()"]);
    expect(ended()).toBe(1);
    expect(logs).toEqual([expect.stringMatching(/^Replication check OK on aws: 1 slots, 1 subscriptions$/)]);
    expect(errors).toEqual([]);
    expect(process.exitCode).toBeUndefined();
  });

  test("logs the problems and sets exit code 1 when unhealthy", async () => {
    const { pool, ended } = fakePool({ rows: [slot({ active: false }), subscription({ enabled: false })] });
    usePool(pool);
    await main();
    expect(errors).toEqual([
      "Replication check failed: slot mc_sub_aws_to_google is not active; " +
        "subscription mc_sub_google_to_aws is disabled",
    ]);
    expect(logs).toEqual([]);
    expect(process.exitCode).toBe(1);
    expect(ended()).toBe(1);
  });

  test("rethrows a database failure and still ends the pool", async () => {
    const { pool, ended } = fakePool(new Error("function ops.replication_health() does not exist"));
    usePool(pool);
    await expect(main()).rejects.toThrow("does not exist");
    expect(ended()).toBe(1);
  });
});
