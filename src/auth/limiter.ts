import { createHash } from "node:crypto";

/**
 * Limit on failed logins per email (docs/books-app.md, section 6.8). In
 * memory: each API container counts on its own, and a restart clears it.
 */

export const LOGIN_FAILURE_LIMIT = 5;
/** Failures older than this do not count, and a lock lasts this long. */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Upper bound on the entries kept; the oldest are dropped first. */
export const LOGIN_MAX_ENTRIES = 10_000;

interface Entry {
  /** Times (ms) of failed logins, oldest first. */
  failures: number[];
  /** Attempts that were admitted and have not finished yet. */
  pending: number;
  /** Set when the limit is reached: locked until this time (ms). */
  lockedUntil?: number;
}

/** One admitted login. Each attempt is settled once; later calls do nothing. */
export interface Attempt {
  succeeded(): void;
  failed(): void;
  /** Ends the attempt without counting it, for example after a database error. */
  aborted(): void;
}

export type Admission =
  | { allowed: true; attempt: Attempt }
  | { allowed: false; retryAfterSeconds: number };

/** The key is a hash, so the memory of an entry stays small and no email is kept. */
const keyOf = (email: string): string => createHash("sha256").update(email).digest("hex");

export class LoginLimiter {
  private readonly entries = new Map<string, Entry>();

  /** `now` is injectable so that tests can move the clock. */
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Admits a login for this (normalized) email, or refuses it while locked.
   * The attempt is reserved here, before the password check, so that parallel
   * requests cannot pass the limit together.
   */
  acquire(email: string): Admission {
    const key = keyOf(email);
    const now = this.now();
    const entry = this.live(key, now);
    const count = (entry?.failures.length ?? 0) + (entry?.pending ?? 0);
    if (entry?.lockedUntil !== undefined || count >= LOGIN_FAILURE_LIMIT) {
      // A refused attempt changes nothing, so it does not prolong the lock.
      const retryMs = entry?.lockedUntil !== undefined ? entry.lockedUntil - now : LOGIN_WINDOW_MS;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)) };
    }
    const current = entry ?? { failures: [], pending: 0 };
    current.pending += 1;
    this.store(key, current, now);

    let settled = false;
    const settle = (): boolean => {
      if (settled) {
        return false;
      }
      settled = true;
      return true;
    };
    return {
      allowed: true,
      attempt: {
        succeeded: () => {
          if (!settle()) {
            return;
          }
          // A success clears the entry.
          this.entries.delete(key);
        },
        failed: () => {
          if (!settle()) {
            return;
          }
          const at = this.now();
          const target = this.live(key, at) ?? { failures: [], pending: 0 };
          // The entry may have been dropped by the cap while this attempt ran.
          target.pending = Math.max(0, target.pending - 1);
          target.failures.push(at);
          if (target.failures.length >= LOGIN_FAILURE_LIMIT && target.lockedUntil === undefined) {
            target.lockedUntil = at + LOGIN_WINDOW_MS;
          }
          this.store(key, target, at);
        },
        aborted: () => {
          if (!settle()) {
            return;
          }
          const at = this.now();
          const target = this.live(key, at);
          if (target) {
            // Another attempt's success may have replaced the entry meanwhile.
            target.pending = Math.max(0, target.pending - 1);
            this.store(key, target, at);
          }
        },
      },
    };
  }

  /** The entry without expired failures and an expired lock, or undefined. */
  private live(key: string, now: number): Entry | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }
    entry.failures = entry.failures.filter((at) => now - at < LOGIN_WINDOW_MS);
    if (entry.lockedUntil !== undefined && entry.lockedUntil <= now) {
      entry.lockedUntil = undefined;
    }
    return entry;
  }

  /** Stores the entry as the newest (Map order), or drops it when it holds nothing. */
  private store(key: string, entry: Entry, now: number): void {
    this.entries.delete(key);
    entry.failures = entry.failures.filter((at) => now - at < LOGIN_WINDOW_MS);
    if (entry.failures.length > 0 || entry.pending > 0 || entry.lockedUntil !== undefined) {
      this.entries.set(key, entry);
    }
    while (this.entries.size > LOGIN_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      this.entries.delete(oldest as string);
    }
  }
}
