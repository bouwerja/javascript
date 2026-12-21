import { InvalidArgumentError, TooManyRequestsError } from "../errors.js";

/**
 * Limits how many requests each client may make in a fixed time window.
 *
 * Configured in the env file (see src/config.js and .env.example):
 *   RATE_LIMIT_MAX             requests allowed per client per window (0 turns it off)
 *   RATE_LIMIT_WINDOW_SECONDS  length of the window
 *   TRUST_PROXY                proxy hops in front of the app, so clients are told
 *                              apart by their real IP address rather than the proxy's
 *
 * Applied in src/routes/index.js (GET /health, in src/app.js, is never limited), before
 * authentication, so failed token guesses count towards the limit.
 *
 * Every limited response carries RateLimit-Limit, RateLimit-Remaining and
 * RateLimit-Reset headers. A client over the limit receives 429 Too Many
 * Requests with a Retry-After header (seconds).
 *
 * Counts are kept in this process's memory: they reset when the app restarts,
 * and each process counts separately if you run more than one.
 *
 * Options:
 *   max           requests allowed per window; 0 disables limiting
 *   windowMs      window length in milliseconds
 *   keyGenerator  (req) => key that identifies a client (default: req.ip)
 *   now           clock function, replaceable in tests (default: Date.now)
 */
export function createRateLimiter({
  max,
  windowMs,
  keyGenerator = (req) => req.ip,
  now = Date.now,
} = {}) {
  if (!Number.isInteger(max) || max < 0) {
    throw new InvalidArgumentError("[createRateLimiter] max must be an integer of 0 or more.");
  }
  if (max === 0) {
    return function rateLimitDisabled(req, res, next) {
      next();
    };
  }
  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new InvalidArgumentError("[createRateLimiter] windowMs must be a positive integer.");
  }

  const clients = new Map(); // key -> { count, resetAt }
  let nextSweepAt = now() + windowMs;

  // Removes expired entries once per window, so memory stays bounded by the
  // number of clients seen in one window. No timers are needed.
  function sweep(time) {
    for (const [key, entry] of clients) {
      if (entry.resetAt <= time) clients.delete(key);
    }
    nextSweepAt = time + windowMs;
  }

  return function rateLimit(req, res, next) {
    const time = now();
    if (time >= nextSweepAt) sweep(time);

    const key = keyGenerator(req) || "unknown";
    let entry = clients.get(key);
    if (!entry || entry.resetAt <= time) {
      entry = { count: 0, resetAt: time + windowMs };
      clients.set(key, entry);
    }
    entry.count += 1;

    const secondsToReset = Math.max(1, Math.ceil((entry.resetAt - time) / 1000));
    res.setHeader("RateLimit-Limit", String(max));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, max - entry.count)));
    res.setHeader("RateLimit-Reset", String(secondsToReset));

    if (entry.count > max) {
      res.setHeader("Retry-After", String(secondsToReset));
      throw new TooManyRequestsError();
    }

    return next();
  };
}
