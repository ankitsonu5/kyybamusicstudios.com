import {
  pbkdf2,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";

/**
 * scrypt (memory-hard, built into Node). N=2^16, r=8, p=1 (OWASP).
 * Stored as scrypt$N$r$p$saltB64$hashB64 so parameters can be raised later.
 */
const N = 2 ** 16;
const R = 8;
const P = 1;
const KEYLEN = 64;
const MAXMEM = 256 * 1024 * 1024;

function scrypt(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(
      password.normalize("NFKC"),
      salt,
      KEYLEN,
      { N: n, r, p, maxmem: MAXMEM },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, N, R, P);
  return [
    "scrypt",
    N,
    R,
    P,
    salt.toString("base64"),
    key.toString("base64"),
  ].join("$");
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const expected = Buffer.from(hashB64, "base64");
  const key = await scrypt(
    password,
    Buffer.from(saltB64, "base64"),
    Number(n),
    Number(r),
    Number(p),
  );
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Verified when the email doesn't exist, so response time doesn't reveal it. */
export const DUMMY_HASH = [
  "scrypt",
  N,
  R,
  P,
  Buffer.alloc(16).toString("base64"),
  Buffer.alloc(64).toString("base64"),
].join("$");

export function needsRehash(stored: string): boolean {
  const [, n, r, p] = stored.split("$");
  return Number(n) < N || Number(r) !== R || Number(p) !== P;
}

/**
 * Payload CMS password (migrated users): PBKDF2-SHA256 over the hex salt
 * string. "pbkdf2-sha256-v1:" = 600k iterations, "pbkdf2-sha256-100k-v1:" =
 * 100k (both 32-byte keys); no prefix = Payload's legacy 25k iterations, 512 bytes.
 */
export async function verifyPayloadPassword(
  password: string,
  legacy: { salt?: unknown; hash?: unknown },
): Promise<boolean> {
  const { salt, hash } = legacy;
  if (typeof salt !== "string" || typeof hash !== "string") return false;
  let iterations = 25_000;
  let keyLength = 512;
  let hex = hash;
  for (const [prefix, iter] of [
    ["pbkdf2-sha256-100k-v1:", 100_000],
    ["pbkdf2-sha256-v1:", 600_000],
  ] as const) {
    if (hash.startsWith(prefix)) {
      iterations = iter;
      keyLength = 32;
      hex = hash.slice(prefix.length);
    }
  }
  const expected = Buffer.from(hex, "hex");
  const key = await new Promise<Buffer>((resolve, reject) =>
    pbkdf2(password, salt, iterations, keyLength, "sha256", (err, k) =>
      err ? reject(err) : resolve(k),
    ),
  );
  return key.length === expected.length && timingSafeEqual(key, expected);
}

/** Policy from the contract: 12+ characters with upper case, lower case and a digit. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 12) return "Use at least 12 characters.";
  if (pw.length > 200) return "Use at most 200 characters.";
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw))
    return "Use upper-case and lower-case letters and at least one digit.";
  return null;
}

/** A random password that satisfies the policy (create-admin script). */
export function randomPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  for (;;) {
    const bytes = randomBytes(20);
    const pw = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
    if (!passwordProblem(pw)) return pw;
  }
}
