import { LoginLimiter, LOGIN_MAX_ENTRIES } from "../src/auth/limiter";

const MINUTE = 60 * 1000;
const EMAIL = "alice@example.com";

const clock = (start = Date.UTC(2027, 0, 1)) => {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
};

/** Admits one login and fails it. */
const failOnce = (limiter: LoginLimiter, email = EMAIL): void => {
  const admission = limiter.acquire(email);
  if (!admission.allowed) {
    throw new Error("expected the attempt to be admitted");
  }
  admission.attempt.failed();
};

/** Asks whether a login would be admitted, and ends the probe without counting it. */
const canLogin = (limiter: LoginLimiter, email = EMAIL): boolean => {
  const admission = limiter.acquire(email);
  if (admission.allowed) {
    admission.attempt.aborted();
  }
  return admission.allowed;
};

describe("LoginLimiter", () => {
  test("admits five failed logins and refuses the sixth", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let i = 0; i < 5; i++) {
      failOnce(limiter);
    }
    expect(canLogin(limiter)).toBe(false);
  });

  test("the sixth attempt is refused with a Retry-After of 15 minutes", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let i = 0; i < 5; i++) {
      failOnce(limiter);
    }
    expect(limiter.acquire(EMAIL)).toEqual({ allowed: false, retryAfterSeconds: 15 * 60 });
  });

  test("the lock ends 15 minutes after the fifth failure", () => {
    const time = clock();
    const limiter = new LoginLimiter(time.now);
    for (let i = 0; i < 5; i++) {
      failOnce(limiter);
    }
    time.advance(15 * MINUTE - 1000);
    expect(limiter.acquire(EMAIL)).toEqual({ allowed: false, retryAfterSeconds: 1 });
    time.advance(1000);
    expect(canLogin(limiter)).toBe(true);
  });

  test("refused attempts do not prolong the lock", () => {
    const time = clock();
    const limiter = new LoginLimiter(time.now);
    for (let i = 0; i < 5; i++) {
      failOnce(limiter);
    }
    time.advance(10 * MINUTE);
    for (let i = 0; i < 20; i++) {
      expect(canLogin(limiter)).toBe(false);
    }
    expect(limiter.acquire(EMAIL)).toEqual({ allowed: false, retryAfterSeconds: 5 * 60 });
    time.advance(5 * MINUTE);
    expect(canLogin(limiter)).toBe(true);
  });

  test("failures older than 15 minutes do not count", () => {
    const time = clock();
    const limiter = new LoginLimiter(time.now);
    for (let i = 0; i < 4; i++) {
      failOnce(limiter);
    }
    time.advance(15 * MINUTE);
    // The four old failures have expired: four more are allowed, the fifth is refused.
    for (let i = 0; i < 4; i++) {
      failOnce(limiter);
    }
    expect(canLogin(limiter)).toBe(true);
    failOnce(limiter);
    expect(canLogin(limiter)).toBe(false);
  });

  test("a success clears the failures", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let i = 0; i < 4; i++) {
      failOnce(limiter);
    }
    const admission = limiter.acquire(EMAIL);
    if (!admission.allowed) {
      throw new Error("expected admission");
    }
    admission.attempt.succeeded();
    for (let i = 0; i < 4; i++) {
      failOnce(limiter);
    }
    expect(canLogin(limiter)).toBe(true);
  });

  test("emails are counted separately", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let i = 0; i < 5; i++) {
      failOnce(limiter, "alice@example.com");
    }
    expect(canLogin(limiter, "alice@example.com")).toBe(false);
    expect(canLogin(limiter, "bob@example.com")).toBe(true);
  });

  test("parallel requests cannot pass the limit: 5 admitted, the rest refused", () => {
    const limiter = new LoginLimiter(clock().now);
    const admissions = Array.from({ length: 20 }, () => limiter.acquire(EMAIL));
    expect(admissions.filter((a) => a.allowed)).toHaveLength(5);
    expect(admissions.filter((a) => !a.allowed)).toHaveLength(15);
    for (const admission of admissions) {
      if (admission.allowed) {
        admission.attempt.failed();
      }
    }
    expect(canLogin(limiter)).toBe(false);
  });

  test("an attempt settled twice counts once", () => {
    const limiter = new LoginLimiter(clock().now);
    const admission = limiter.acquire(EMAIL);
    if (!admission.allowed) {
      throw new Error("expected admission");
    }
    admission.attempt.failed();
    admission.attempt.failed();
    admission.attempt.aborted();
    for (let i = 0; i < 3; i++) {
      failOnce(limiter);
    }
    // Four failures in total: still allowed.
    expect(canLogin(limiter)).toBe(true);
  });

  test("a database error releases the reserved attempt and is not counted", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let round = 0; round < 10; round++) {
      const admission = limiter.acquire(EMAIL);
      if (!admission.allowed) {
        throw new Error("a database error must not lock the account");
      }
      admission.attempt.aborted();
    }
    for (let i = 0; i < 4; i++) {
      failOnce(limiter);
    }
    expect(canLogin(limiter)).toBe(true);
  });

  test("a reserved attempt counts until it is released", () => {
    const limiter = new LoginLimiter(clock().now);
    const first = limiter.acquire(EMAIL);
    if (!first.allowed) {
      throw new Error("expected admission");
    }
    for (let i = 0; i < 4; i++) {
      failOnce(limiter);
    }
    expect(canLogin(limiter)).toBe(false);
    first.attempt.aborted();
    expect(canLogin(limiter)).toBe(true);
  });

  test("the entries are capped: the oldest are dropped first", () => {
    const limiter = new LoginLimiter(clock().now);
    for (let i = 0; i < 5; i++) {
      failOnce(limiter, "oldest@example.com");
    }
    expect(canLogin(limiter, "oldest@example.com")).toBe(false);
    for (let i = 0; i < LOGIN_MAX_ENTRIES; i++) {
      failOnce(limiter, `user${i}@example.com`);
    }
    // The oldest entry was dropped, so its lock is gone too.
    expect(canLogin(limiter, "oldest@example.com")).toBe(true);
    // The newest entry is kept.
    const newest = `user${LOGIN_MAX_ENTRIES - 1}@example.com`;
    for (let i = 0; i < 4; i++) {
      failOnce(limiter, newest);
    }
    expect(canLogin(limiter, newest)).toBe(false);
  }, 30_000);
});
