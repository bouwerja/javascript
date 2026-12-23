import { InvalidArgumentError } from "../errors.js";

/**
 * Slows down repeated failed sign-ins to one account, from any IP address,
 * without ever locking the account. Used by AuthController.login.
 *
 *   - The first `afterFailures` failed sign-ins in a row are not slowed.
 *   - After that, the account waits before its next attempt: 1 second, then
 *     2, 4, 8 ... doubling with each further failure, up to `maxDelaySeconds`.
 *     An attempt during the wait gets 429 with Retry-After, without its
 *     password being checked.
 *   - A successful sign-in clears the failures. They are also forgotten an
 *     hour after the last one.
 *   - An IP address the account has signed in from successfully (in the last
 *     30 days, up to 10 addresses per account) is never slowed, so someone
 *     attacking the account from elsewhere cannot keep its owner out. Those
 *     addresses are still limited by LOGIN_RATE_LIMIT_* (per address and email).
 *
 * Each attempt counts as a failure from the moment it starts until it
 * succeeds, so many attempts sent at the same moment cannot all slip through
 * before the first one fails.
 *
 * Accounts are told apart by the email as typed (trimmed, lower case),
 * whether or not an account exists, so the slowdown does not reveal which
 * emails have accounts.
 *
 * Kept in this process's memory, like the rate limits: it starts empty when
 * the app restarts, and each process counts separately.
 *
 * Configured in the env file (see src/config.js and .env.example):
 *   LOGIN_SLOWDOWN_AFTER_FAILURES  failures in a row before slowing starts
 *   LOGIN_SLOWDOWN_MAX_SECONDS     the longest wait; 0 turns the slowdown off
 *
 *   const slowdown = createLoginSlowdown({ afterFailures: 5, maxDelaySeconds: 300 });
 *   const wait = slowdown.startAttempt(email, req.ip); // 0: go ahead; else seconds to wait
 *   ... check the password ...
 *   slowdown.succeeded(email, req.ip);                 // only if it was right
 */

/** Failures are forgotten this long after the last one. */
export const FAILURE_MEMORY_MS = 60 * 60_000;
/** How long an address that signed in successfully stays exempt. */
export const KNOWN_ADDRESS_MEMORY_MS = 30 * 24 * 60 * 60_000;
/** Most addresses remembered per account (the most recent are kept). */
export const KNOWN_ADDRESSES_PER_ACCOUNT = 10;

const SWEEP_INTERVAL_MS = 60_000;

export function createLoginSlowdown({ afterFailures, maxDelaySeconds, now = () => Date.now() } = {}) {
  if (!Number.isInteger(afterFailures) || afterFailures < 1) {
    throw new InvalidArgumentError("[createLoginSlowdown] afterFailures must be a whole number of 1 or more.");
  }
  if (!Number.isInteger(maxDelaySeconds) || maxDelaySeconds < 0) {
    throw new InvalidArgumentError("[createLoginSlowdown] maxDelaySeconds must be a whole number of 0 or more.");
  }

  const enabled = maxDelaySeconds > 0;
  const failures = new Map(); // account -> { count, lastAt }
  const knownAddresses = new Map(); // account -> Map(ip -> last successful sign-in)
  let nextSweepAt = now() + SWEEP_INTERVAL_MS;

  function failuresOf(account, time) {
    const entry = failures.get(account);
    if (entry && time - entry.lastAt > FAILURE_MEMORY_MS) {
      failures.delete(account);
      return undefined;
    }
    return entry;
  }

  function isKnownAddress(account, ip, time) {
    const lastSuccessAt = ip ? knownAddresses.get(account)?.get(ip) : undefined;
    return lastSuccessAt !== undefined && time - lastSuccessAt <= KNOWN_ADDRESS_MEMORY_MS;
  }

  // Removes forgotten failures and addresses once a minute, so memory stays bounded.
  function sweepIfDue(time) {
    if (time < nextSweepAt) return;
    for (const [account, entry] of failures) {
      if (time - entry.lastAt > FAILURE_MEMORY_MS) failures.delete(account);
    }
    for (const [account, addresses] of knownAddresses) {
      for (const [ip, at] of addresses) {
        if (time - at > KNOWN_ADDRESS_MEMORY_MS) addresses.delete(ip);
      }
      if (addresses.size === 0) knownAddresses.delete(account);
    }
    nextSweepAt = time + SWEEP_INTERVAL_MS;
  }

  return Object.freeze({
    enabled,
    afterFailures,
    maxDelaySeconds,

    /**
     * Call before checking the password. Returns 0 if the attempt may go
     * ahead (it then counts as a failure until succeeded() is called), or the
     * whole number of seconds the account must still wait (nothing counted).
     */
    startAttempt(email, ip) {
      if (!enabled) return 0;
      const time = now();
      sweepIfDue(time);
      const account = accountKey(email);
      const entry = failuresOf(account, time);

      if (entry && entry.count >= afterFailures && !isKnownAddress(account, ip, time)) {
        const delayMs = Math.min(maxDelaySeconds, 2 ** (entry.count - afterFailures)) * 1000;
        const remainingMs = entry.lastAt + delayMs - time;
        if (remainingMs > 0) return Math.ceil(remainingMs / 1000);
      }

      failures.set(account, { count: (entry?.count ?? 0) + 1, lastAt: time });
      return 0;
    },

    /** The password was right: clears the account's failures and remembers the address. */
    succeeded(email, ip) {
      if (!enabled) return;
      const account = accountKey(email);
      failures.delete(account);
      if (!ip) return;

      const addresses = knownAddresses.get(account) ?? new Map();
      addresses.delete(ip); // re-added below as the most recent
      addresses.set(ip, now());
      while (addresses.size > KNOWN_ADDRESSES_PER_ACCOUNT) {
        addresses.delete(addresses.keys().next().value); // the oldest
      }
      knownAddresses.set(account, addresses);
    },
  });
}

/* ---------- Helpers (module-private) ---------- */

function accountKey(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}
