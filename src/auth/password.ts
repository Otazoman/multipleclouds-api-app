import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/**
 * Password hashes (docs/books-app.md, section 6.4). Format:
 * scrypt$N=<n>$r=<r>$p=<p>$<salt, base64url>$<key, base64url>
 * The parameters are stored with each hash, so they can change later.
 */

// OWASP minimum for scrypt: N=2^14, r=8, p=5 (about 16 MB of memory).
const N = 16384;
const R = 8;
const P = 5;
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const MIN_LENGTH = 12;
const MAX_LENGTH = 128;

// Upper bounds for the parameters read from a stored value: memory is
// 128 * N * r bytes, so these keep one verification to about 128 MB.
const MAX_N = 2 ** 17;
const MAX_R = 8;
const MAX_P = 8;

const STORED = /^scrypt\$N=(\d{1,6})\$r=(\d{1,2})\$p=(\d{1,2})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

/** Passwords are compared after Unicode normalization (NFKC). */
const normalize = (password: string): string => password.normalize("NFKC");

/** True when the password has 12 to 128 characters (code points). */
export const checkPasswordLength = (password: string): boolean => {
  const length = [...normalize(password)].length;
  return length >= MIN_LENGTH && length <= MAX_LENGTH;
};

const derive = (
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
  keyLength: number,
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(
      normalize(password),
      salt,
      keyLength,
      { N: n, r, p, maxmem: 256 * n * r },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });

export const hashPassword = async (password: string): Promise<string> => {
  if (!checkPasswordLength(password)) {
    throw new Error(`Password must be ${MIN_LENGTH} to ${MAX_LENGTH} characters long`);
  }
  const salt = randomBytes(SALT_LENGTH);
  const key = await derive(password, salt, N, R, P, KEY_LENGTH);
  return `scrypt$N=${N}$r=${R}$p=${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
};

/** False for a wrong password and for a malformed stored value. */
export const verifyPassword = async (password: string, stored: string): Promise<boolean> => {
  const match = STORED.exec(stored);
  if (!match) {
    return false;
  }
  const [, nText, rText, pText, saltText, keyText] = match;
  const n = Number(nText);
  const r = Number(rText);
  const p = Number(pText);
  const valid =
    n >= 2 && n <= MAX_N && (n & (n - 1)) === 0 && r >= 1 && r <= MAX_R && p >= 1 && p <= MAX_P;
  const expected = Buffer.from(keyText, "base64url");
  if (!valid || expected.length !== KEY_LENGTH || expected.toString("base64url") !== keyText) {
    return false;
  }
  const actual = await derive(
    password,
    Buffer.from(saltText, "base64url"),
    n,
    r,
    p,
    KEY_LENGTH,
  );
  return timingSafeEqual(actual, expected);
};

let dummy: Promise<string> | undefined;

/**
 * A hash of a random password with the current parameters. Login verifies
 * against it for unknown emails, so that they take as long as known ones.
 */
export const dummyHash = (): Promise<string> =>
  (dummy ??= hashPassword(randomBytes(24).toString("base64url")));
