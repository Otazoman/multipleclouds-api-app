import { Pool } from "pg";
import { AppConfig, loadConfig } from "./config";
import { createPool } from "./db";

/**
 * `node dist/replication-check.js`: checks this node's replication slots and
 * subscriptions (ops.replication_health, migrations/0005) against the limits
 * REPLICATION_MAX_SLOT_WAL_BYTES and REPLICATION_MAX_RECEIVE_DELAY_MINUTES.
 * Run by the scheduled job of each cloud (the same image and settings as the
 * API), every few minutes. It reads this node only: a node that is down shows
 * up as a failure on the other nodes.
 *
 * Exit code 1 and a "Replication check failed: ..." line on any problem, so
 * that the log alert of each cloud can match it (docs/operations.md).
 */

export type ReplicationLimits = AppConfig["replicationCheck"];

/** One row of ops.replication_health(); bigint columns arrive as strings. */
export interface ReplicationHealthRow {
  kind: "slot" | "subscription";
  name: string;
  active: boolean | null;
  wal_status: string | null;
  retained_wal_bytes: string | null;
  enabled: boolean | null;
  worker_running: boolean | null;
  last_msg_receipt_time: Date | null;
}

/**
 * Problems found in `rows` (empty when the replication is healthy). `now` is
 * a parameter so that the age of the last message can be tested.
 */
export const findReplicationProblems = (
  rows: readonly ReplicationHealthRow[],
  limits: ReplicationLimits,
  now: Date,
): string[] => {
  const problems: string[] = [];
  for (const row of rows) {
    if (row.kind === "slot") {
      // Changes kept for a subscriber on another node.
      if (row.active !== true) {
        problems.push(`slot ${row.name} is not active`);
      }
      if (row.wal_status === "lost" || row.wal_status === "unreserved") {
        problems.push(`slot ${row.name} has wal_status ${row.wal_status}`);
      }
      const retained = Number(row.retained_wal_bytes ?? 0);
      if (retained > limits.maxSlotWalBytes) {
        problems.push(
          `slot ${row.name} retains ${retained} bytes of WAL (max ${limits.maxSlotWalBytes})`,
        );
      }
    } else {
      // Changes received from another node.
      if (row.enabled !== true) {
        problems.push(`subscription ${row.name} is disabled`);
      }
      if (row.worker_running !== true) {
        problems.push(`subscription ${row.name} has no apply worker running`);
      }
      if (row.last_msg_receipt_time === null) {
        problems.push(`subscription ${row.name} has never received a message`);
      } else {
        const minutes = (now.getTime() - row.last_msg_receipt_time.getTime()) / 60_000;
        if (minutes > limits.maxReceiveDelayMinutes) {
          problems.push(
            `subscription ${row.name} last received a message ${Math.floor(minutes)} minutes ago ` +
              `(max ${limits.maxReceiveDelayMinutes})`,
          );
        }
      }
    }
  }
  return problems;
};

/** Reads the replication state of this node (migrations/0005_replication_health.sql). */
export const readReplicationHealth = async (
  pool: Pool,
): Promise<ReplicationHealthRow[]> => {
  const { rows } = await pool.query<ReplicationHealthRow>(
    "SELECT * FROM ops.replication_health()",
  );
  return rows;
};

export const main = async (): Promise<void> => {
  const config = loadConfig();
  const pool = createPool(config.db);
  try {
    const rows = await readReplicationHealth(pool);
    const problems = findReplicationProblems(rows, config.replicationCheck, new Date());
    if (problems.length > 0) {
      console.error("Replication check failed: " + problems.join("; "));
      process.exitCode = 1;
      return;
    }
    const slots = rows.filter((row) => row.kind === "slot").length;
    const subscriptions = rows.length - slots;
    console.log(
      `Replication check OK on ${config.cloudId}: ${slots} slots, ${subscriptions} subscriptions`,
    );
  } finally {
    await pool.end();
  }
};

if (require.main === module) {
  main().catch((error: Error) => {
    console.error(`Replication check failed: ${error.message}`);
    process.exitCode = 1;
  });
}
