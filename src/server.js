// Must stay the first import: outside development it stops console output
// before any other module loads (see src/utils/holdStartupOutput.js).
import "./utils/holdStartupOutput.js";
import http from "node:http";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { getSchedulerStatus, startScheduler, stopScheduler } from "./jobs/index.js";
import { createHealthCheck } from "./health/index.js";
import { createModels } from "./register.js";
import { configureLogger, logger, reportStartupFailure } from "./utils/logger.js";
import { formatLocalTime } from "./utils/time.js";
import { createTokenService } from "./utils/tokens.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;

const state = {
  server: undefined,
  pool: undefined,
  health: undefined,
  schedulerStarted: false,
  shuttingDown: false,
};

async function bootstrap() {
  const config = loadConfig();

  // First, so that everything after this is logged to the right place.
  configureLogger({ nodeEnv: config.nodeEnv, logDir: config.logDir, timezone: config.timezone });
  logger.info(
    config.nodeEnv === "development"
      ? "[Logger] Development mode: logs are printed to the console only."
      : `[Logger] Logs are written to ${config.logDir}.`,
  );

  // Loaded after the logger, so that a database configuration error is logged too.
  const { db, pool, schema, DB_MODE, DB_LIMITS, DB_TARGET } = await import("./db/index.js");
  state.pool = pool;

  if (DB_MODE === "mock") {
    logger.info("[Database] Mock mode: SQL is logged, not executed (set DB_MODE=mysql to connect).");
  } else {
    const { connectionLimit, queueLimit, queryTimeoutMs } = DB_LIMITS;
    logger.info(
      `[Database] Up to ${connectionLimit} connection(s); ` +
        `${queueLimit > 0 ? `up to ${queueLimit}` : "no limit on"} request(s) waiting for one; ` +
        `queries time out after ${queryTimeoutMs / 1000} s.`,
    );
    if (queueLimit === 0) {
      logger.warn("[Database] DB_QUEUE_LIMIT=0: requests wait for a free connection without limit.");
    }
  }

  // Fail fast if the database is unreachable.
  await pool.query("SELECT 1");

  const { accessTokenSeconds, refreshTokenSeconds } = config.jwt;
  logger.info(
    `[Auth] JWT sign-in: access tokens last ${accessTokenSeconds / 60} min, ` +
      `refresh tokens ${refreshTokenSeconds / 86_400} day(s); ` +
      `${config.apiTokens.length} static API token(s).`,
  );

  const { afterFailures, maxDelaySeconds } = config.loginSlowdown;
  if (maxDelaySeconds > 0) {
    logger.info(
      `[Auth] Sign-in slowdown: after ${afterFailures} failed sign-ins in a row, an account ` +
        `waits up to ${maxDelaySeconds} s between attempts (never locked).`,
    );
  } else {
    logger.warn("[Auth] Sign-in slowdown disabled (LOGIN_SLOWDOWN_MAX_SECONDS=0).");
  }

  const { max, windowMs } = config.rateLimit;
  if (max > 0) {
    const proxies = config.trustProxy > 0 ? `, trusting ${config.trustProxy} proxy hop(s)` : "";
    logger.info(`[RateLimit] ${max} requests per ${windowMs / 1000} s per client${proxies}.`);
  } else {
    logger.warn("[RateLimit] Disabled (RATE_LIMIT_MAX=0).");
  }

  // Development only: docs/ is never loaded in any other environment.
  const documentation =
    config.nodeEnv === "development" ? await loadDocumentation(config) : undefined;
  state.health = createHealthCheck({
    config,
    database: { mode: DB_MODE, pool, schema, limits: DB_LIMITS, target: DB_TARGET },
    tokens: createTokenService(config.jwt),
    getServerState: () => ({
      listening: Boolean(state.server?.listening),
      shuttingDown: state.shuttingDown,
    }),
    getSchedulerStatus,
  });

  const app = createApp({
    models: createModels(db),
    config,
    documentation,
    health: state.health,
  });

  state.server = http.createServer(app);
  await new Promise((resolve, reject) => {
    state.server.once("error", reject);
    state.server.listen(config.port, resolve);
  });

  const startedAt = formatLocalTime(new Date(), {
    timeZone: config.timezone,
    locale: config.locale,
  });
  logger.info(`[Server] Started at ${startedAt} (${config.nodeEnv}).`);
  logger.info(`[Server] API running on http://localhost:${config.port}${config.apiPrefix}`);
  logger.info(`[Server] Health check: http://localhost:${config.port}/health`);
  if (documentation) {
    logger.info(`[Docs] Developer documentation: http://localhost:${config.port}/documentation`);
  }

  if (config.schedulerEnabled) {
    state.schedulerStarted = await startScheduler({ timezone: config.timezone });
  } else if (config.nodeEnv === "development") {
    logger.info("[Scheduler] Disabled (set SCHEDULER_ENABLED=true to enable).");
  } else {
    logger.warn(
      "[Scheduler] Disabled: scheduled jobs, including the nightly deletion of expired " +
        "refresh tokens, will not run. Set SCHEDULER_ENABLED=true.",
    );
  }

  // One health check at startup, so problems show in the log straight away.
  // The server keeps running either way; GET /health reports the details.
  await state.health.run();
}

/**
 * Loads the developer documentation (docs/), in development only. In every
 * other environment this function is not called, so docs/ is never loaded.
 * If a project deletes docs/, the server starts without it.
 */
async function loadDocumentation(config) {
  try {
    const { createDocsRouter } = await import("../docs/index.js");
    return createDocsRouter({ apiPrefix: config.apiPrefix, port: config.port });
  } catch (err) {
    if (err?.code === "ERR_MODULE_NOT_FOUND" && /docs[\\/]index\.js/.test(err.message)) {
      logger.info("[Docs] There is no docs/ folder, so /documentation is not available.");
      return undefined;
    }
    throw err;
  }
}

async function shutdown(reason, exitCode = 0) {
  if (state.shuttingDown) return;
  state.shuttingDown = true;
  logger.info(`[Server] Shutting down (${reason})...`);

  const forceExit = setTimeout(() => {
    logger.error(`[Server] Shutdown exceeded ${SHUTDOWN_TIMEOUT_MS} ms; forcing exit.`);
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    if (state.server) {
      await new Promise((resolve) => state.server.close(() => resolve()));
    }
    if (state.schedulerStarted) {
      await stopScheduler();
    }
    state.health?.close();
    if (state.pool) {
      await state.pool.end();
    }
  } catch (err) {
    logger.error("[Server] Error during shutdown", err);
    exitCode = 1;
  } finally {
    clearTimeout(forceExit);
    process.exit(exitCode);
  }
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

process.on("unhandledRejection", (reason) => {
  logger.error("[Process] Unhandled rejection", reason);
  shutdown("unhandledRejection", 1);
});

process.on("uncaughtException", (err) => {
  logger.error("[Process] Uncaught exception", err);
  shutdown("uncaughtException", 1);
});

bootstrap().catch((err) => {
  reportStartupFailure(err);
  shutdown("startup failure", 1);
});
