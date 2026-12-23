/**
 * Application configuration, read from environment variables.
 *
 * Every setting is resolved here, so this file and .env.example are the
 * single reference for what can be configured:
 *   loadConfig()          the HTTP server's settings (used by src/server.js)
 *   loadDatabaseConfig()  the database settings (used by src/db/index.js, which
 *                         scheduled jobs and scripts load without the server's
 *                         settings)
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigurationError } from "./errors.js";

/** The application's own folder (the one holding package.json). */
export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const ENVIRONMENTS = Object.freeze(["development", "test", "production"]);

export const DEFAULT_TIMEZONE = "Africa/Johannesburg";
export const DEFAULT_LOCALE = "en-ZA";

/** Used only when RATE_LIMIT_MAX or RATE_LIMIT_WINDOW_SECONDS is missing from the env file. */
export const DEFAULT_RATE_LIMIT = Object.freeze({ max: 100, windowMs: 60_000 });

/** Used only when LOGIN_RATE_LIMIT_MAX or LOGIN_RATE_LIMIT_WINDOW_SECONDS is missing. */
export const DEFAULT_LOGIN_RATE_LIMIT = Object.freeze({ max: 10, windowMs: 900_000 });

/**
 * Used only when LOGIN_SLOWDOWN_AFTER_FAILURES or LOGIN_SLOWDOWN_MAX_SECONDS
 * is missing: after 5 failed sign-ins in a row, an account waits 1 s, 2 s,
 * 4 s ... up to 5 minutes between attempts (see src/utils/loginSlowdown.js).
 */
export const DEFAULT_LOGIN_SLOWDOWN = Object.freeze({ afterFailures: 5, maxDelaySeconds: 300 });

export const MIN_JWT_SECRET_LENGTH = 32;

export const DB_MODES = Object.freeze(["mock", "mysql"]);

/** Used only when the setting is missing from the env file. */
export const DEFAULT_DATABASE_LIMITS = Object.freeze({
  connectionLimit: 10, // DB_CONNECTION_LIMIT
  queueLimit: 100, // DB_QUEUE_LIMIT (0 = no limit)
  queryTimeoutSeconds: 30, // DB_QUERY_TIMEOUT_SECONDS
});

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV;

  if (!ENVIRONMENTS.includes(nodeEnv)) {
    throw new ConfigurationError(
      `NODE_ENV must be one of: ${ENVIRONMENTS.join(", ")} (received "${nodeEnv ?? ""}").`,
    );
  }

  const authDevBypass = env.AUTH_DEV_BYPASS === "true";
  if (nodeEnv === "production" && authDevBypass) {
    throw new ConfigurationError("AUTH_DEV_BYPASS must not be enabled in production.");
  }

  const jwtSecret = env.JWT_SECRET ?? "";
  if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
    throw new ConfigurationError(
      `JWT_SECRET must be set to a random value of at least ${MIN_JWT_SECRET_LENGTH} characters. ` +
        'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"',
    );
  }

  const logDir = resolveLogDir(env.LOG_DIR);

  return Object.freeze({
    nodeEnv,
    logDir,
    port: parseInteger("PORT", env.PORT, 3000, { min: 0, max: 65535 }),
    apiPrefix: env.API_PREFIX || "/api/v1",
    corsOrigin: parseCorsOrigin(env.CORS_ORIGIN),
    authDevBypass,
    apiTokens: parseList(env.API_TOKENS),
    schedulerEnabled: env.SCHEDULER_ENABLED === "true",
    timezone: env.APP_TIMEZONE || DEFAULT_TIMEZONE,
    locale: env.APP_LOCALE || DEFAULT_LOCALE,
    rateLimit: Object.freeze({
      max: parseInteger("RATE_LIMIT_MAX", env.RATE_LIMIT_MAX, DEFAULT_RATE_LIMIT.max, {
        min: 0,
      }),
      windowMs:
        parseInteger(
          "RATE_LIMIT_WINDOW_SECONDS",
          env.RATE_LIMIT_WINDOW_SECONDS,
          DEFAULT_RATE_LIMIT.windowMs / 1000,
          { min: 1 },
        ) * 1000,
    }),
    trustProxy: parseInteger("TRUST_PROXY", env.TRUST_PROXY, 0, { min: 0 }),
    loginRateLimit: Object.freeze({
      max: parseInteger(
        "LOGIN_RATE_LIMIT_MAX",
        env.LOGIN_RATE_LIMIT_MAX,
        DEFAULT_LOGIN_RATE_LIMIT.max,
        { min: 0 },
      ),
      windowMs:
        parseInteger(
          "LOGIN_RATE_LIMIT_WINDOW_SECONDS",
          env.LOGIN_RATE_LIMIT_WINDOW_SECONDS,
          DEFAULT_LOGIN_RATE_LIMIT.windowMs / 1000,
          { min: 1 },
        ) * 1000,
    }),
    loginSlowdown: Object.freeze({
      afterFailures: parseInteger(
        "LOGIN_SLOWDOWN_AFTER_FAILURES",
        env.LOGIN_SLOWDOWN_AFTER_FAILURES,
        DEFAULT_LOGIN_SLOWDOWN.afterFailures,
        { min: 1, max: 1000 },
      ),
      maxDelaySeconds: parseInteger(
        "LOGIN_SLOWDOWN_MAX_SECONDS",
        env.LOGIN_SLOWDOWN_MAX_SECONDS,
        DEFAULT_LOGIN_SLOWDOWN.maxDelaySeconds,
        { min: 0, max: 86_400 },
      ),
    }),
    jwt: Object.freeze({
      secret: jwtSecret,
      issuer: env.JWT_ISSUER || "api",
      audience: env.JWT_AUDIENCE || "api-clients",
      accessTokenSeconds:
        parseInteger("JWT_ACCESS_TOKEN_MINUTES", env.JWT_ACCESS_TOKEN_MINUTES, 15, {
          min: 1,
          max: 1440,
        }) * 60,
      refreshTokenSeconds:
        parseInteger("JWT_REFRESH_TOKEN_DAYS", env.JWT_REFRESH_TOKEN_DAYS, 7, {
          min: 1,
          max: 365,
        }) * 86_400,
    }),
  });
}

/**
 * The database settings. Throws ConfigurationError for an invalid value, so a
 * mistake stops the process at startup rather than under load.
 *
 *   mode              DB_MODE: "mock" (default in development) or "mysql"
 *   connectionLimit   DB_CONNECTION_LIMIT: most connections the pool opens
 *   queueLimit        DB_QUEUE_LIMIT: most requests that may wait for a free
 *                     connection; one more gets DatabaseBusyError (503).
 *                     0 removes the limit
 *   queryTimeoutMs    DB_QUERY_TIMEOUT_SECONDS, in milliseconds: the longest a
 *                     query may run before it fails with DatabaseTimeoutError (503)
 */
export function loadDatabaseConfig(env = process.env) {
  const limits = DEFAULT_DATABASE_LIMITS;

  return Object.freeze({
    mode: resolveDbMode(env),
    host: env.DB_HOST || "127.0.0.1",
    port: parseInteger("DB_PORT", env.DB_PORT, 3306, { min: 1, max: 65535 }),
    database: env.DB_NAME || "app_db",
    user: env.DB_USER || "root",
    password: env.DB_PASSWORD || "",
    connectionLimit: parseInteger(
      "DB_CONNECTION_LIMIT",
      env.DB_CONNECTION_LIMIT,
      limits.connectionLimit,
      { min: 1, max: 1000 },
    ),
    queueLimit: parseInteger("DB_QUEUE_LIMIT", env.DB_QUEUE_LIMIT, limits.queueLimit, {
      min: 0,
      max: 100_000,
    }),
    queryTimeoutMs:
      parseInteger(
        "DB_QUERY_TIMEOUT_SECONDS",
        env.DB_QUERY_TIMEOUT_SECONDS,
        limits.queryTimeoutSeconds,
        { min: 1, max: 3600 },
      ) * 1000,
  });
}

/**
 * Checks LOG_DIR: it must be set, be an absolute path, and point outside the
 * application folder, so that deployments (which replace the application
 * folder) never touch the logs. Returns the normalised path.
 */
export function resolveLogDir(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigurationError(
      "LOG_DIR must be set to the folder where logs are stored, outside the application folder " +
        "(for example /home/ec2-user/logs/my-api or C:\\logs\\my-api).",
    );
  }

  const dir = value.trim();
  if (!path.isAbsolute(dir)) {
    throw new ConfigurationError(`LOG_DIR must be an absolute path (received "${dir}").`);
  }

  const resolved = path.resolve(dir);
  const relative = path.relative(PROJECT_ROOT, resolved);
  const insideProject =
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));

  if (insideProject) {
    throw new ConfigurationError(
      `LOG_DIR must be outside the application folder (${PROJECT_ROOT}); received "${resolved}".`,
    );
  }

  return resolved;
}

/* ---------- Parsers (module-private helpers) ---------- */

/** DB_MODE, defaulting to "mock" in development and "mysql" everywhere else. */
function resolveDbMode(env) {
  const mode = env.DB_MODE?.trim().toLowerCase();

  if (DB_MODES.includes(mode)) return mode;
  if (mode) {
    throw new ConfigurationError(`DB_MODE must be "mock" or "mysql" (received "${env.DB_MODE}").`);
  }

  return env.NODE_ENV === "development" ? "mock" : "mysql";
}

function parseList(value) {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * CORS_ORIGIN:
 *   empty      -> false (no cross-origin requests allowed)
 *   "*"        -> any origin
 *   "a,b"      -> only the listed origins
 */
function parseCorsOrigin(value) {
  const origins = parseList(value);
  if (origins.length === 0) return false;
  if (origins.includes("*")) return "*";
  return origins;
}

function parseInteger(name, value, fallback, { min, max = Number.MAX_SAFE_INTEGER }) {
  if (value === undefined || value.trim() === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    const range =
      max === Number.MAX_SAFE_INTEGER ? `of ${min} or more` : `between ${min} and ${max}`;
    throw new ConfigurationError(`${name} must be an integer ${range} (received "${value}").`);
  }
  return number;
}
