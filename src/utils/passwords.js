import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { InvalidArgumentError, ValidationError } from "../errors.js";

/**
 * Password hashing with scrypt (built into Node.js).
 *
 * Settings follow the OWASP Password Storage Cheat Sheet, which lists
 * N=2^15, r=8, p=3 as one of its equivalent minimum settings (32 MiB per hash).
 * The settings are stored inside each hash, so they can be raised later
 * without breaking existing passwords:
 *
 *   scrypt$<log2 N>$<r>$<p>$<salt, base64url>$<key, base64url>
 */

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const SCRYPT = Object.freeze({ logN: 15, r: 8, p: 3 });
const SALT_BYTES = 16;
const KEY_BYTES = 32;
const MAX_MEMORY = 64 * 1024 * 1024;

const scryptAsync = promisify(scrypt);

// Used to spend the same time on a login whose email does not exist, so the
// response time does not reveal which emails have accounts.
const DUMMY_SALT = randomBytes(SALT_BYTES);

/** Throws ValidationError unless the password meets the length rules. */
export function assertPasswordStrength(password) {
  if (typeof password !== "string") {
    throw new ValidationError("Password must be a string");
  }
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new ValidationError(
      `Password must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters`,
    );
  }
  return password;
}

/** Hashes a password that meets the length rules. */
export async function hashPassword(password) {
  assertPasswordStrength(password);

  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, SCRYPT);

  return [
    "scrypt",
    SCRYPT.logN,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString("base64url"),
    key.toString("base64url"),
  ].join("$");
}

/**
 * True if the password matches the stored hash.
 *
 * With no stored hash (the user has no password, or the email does not
 * exist), it still does the same amount of work and then returns false.
 * Throws InvalidArgumentError if the stored hash is not in the expected format.
 */
export async function verifyPassword(password, storedHash) {
  const candidate =
    typeof password === "string" ? password.slice(0, PASSWORD_MAX_LENGTH) : "";

  if (storedHash === undefined || storedHash === null) {
    await derive(candidate, DUMMY_SALT, SCRYPT);
    return false;
  }

  const { params, salt, key } = parseHash(storedHash);
  const derived = await derive(candidate, salt, params);

  return (
    typeof password === "string" &&
    password.length <= PASSWORD_MAX_LENGTH &&
    derived.length === key.length &&
    timingSafeEqual(derived, key)
  );
}

/* ---------- Helpers (module-private) ---------- */

function derive(password, salt, { logN, r, p }) {
  return scryptAsync(password.normalize("NFKC"), salt, KEY_BYTES, {
    N: 2 ** logN,
    r,
    p,
    maxmem: MAX_MEMORY,
  });
}

function parseHash(storedHash) {
  const parts = typeof storedHash === "string" ? storedHash.split("$") : [];
  const [scheme, logN, r, p, salt, key] = parts;

  if (parts.length !== 6 || scheme !== "scrypt") {
    throw new InvalidArgumentError("Stored password hash is not in the expected format.");
  }

  return {
    params: { logN: Number(logN), r: Number(r), p: Number(p) },
    salt: Buffer.from(salt, "base64url"),
    key: Buffer.from(key, "base64url"),
  };
}
