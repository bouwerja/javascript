import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { PROJECT_ROOT } from "../config.js";
import { MissingDependencyError } from "../errors.js";
import { logger, loggerStatus } from "../utils/logger.js";
import {
  HEALTH_LIMITS,
  checkAuthentication,
  checkConfiguration,
  checkDatabase,
  checkEventLoop,
  checkLogging,
  checkMemory,
  checkScheduler,
  checkSchema,
  checkServer,
} from "./checks.js";

/**
 * The health check behind GET /health.
 *
 * It answers healthy (200) only when every check passes. Any failing check
 * makes the whole report unhealthy (503). See checks.js for what each check
 * tests, and docs/content/health-checks.md for the response.
 *
 * The report never contains secrets (no JWT secret, database user or
 * password, or API tokens). It does contain internal details (host name,
 * database host, versions, paths), so expose /health only to your own
 * network and monitoring; the nginx guide shows how.
 */

/** A report is reused for this long, so a flood of requests cannot load the database. */
export const HEALTH_CACHE_MS = 2000;

/** A check that takes longer than this fails. */
export const HEALTH_CHECK_TIMEOUT_MS = 3000;

/**
 * Creates the health check. Returns { run(), close() }.
 *
 *   config              loadConfig() result
 *   database            { mode, pool, schema, limits, target } from src/db/index.js
 *   tokens              a token service (createTokenService(config.jwt))
 *   getServerState      () => { listening, shuttingDown }
 *   getSchedulerStatus  () => see getSchedulerStatus in src/jobs/index.js
 *   getLoggerStatus     () => see loggerStatus in src/utils/logger.js
 *   cacheMs, checkTimeoutMs, application   for tests
 */
export function createHealthCheck({
  config,
  database,
  tokens,
  getServerState = () => ({ listening: true, shuttingDown: false }),
  getSchedulerStatus = () => ({ running: false, timezone: null, jobs: [] }),
  getLoggerStatus = loggerStatus,
  cacheMs = HEALTH_CACHE_MS,
  checkTimeoutMs = HEALTH_CHECK_TIMEOUT_MS,
  application = readApplication(),
} = {}) {
  if (!config) throw new MissingDependencyError("config", "createHealthCheck");
  if (!database) throw new MissingDependencyError("database", "createHealthCheck");
  if (!tokens) throw new MissingDependencyError("tokens", "createHealthCheck");

  const eventLoop = monitorEventLoopDelay({ resolution: HEALTH_LIMITS.eventLoopResolutionMs });
  eventLoop.enable();

  const context = {
    config,
    database,
    tokens,
    eventLoop,
    getServerState,
    getSchedulerStatus,
    getLoggerStatus,
  };

  let cached = null;
  let cachedAt = 0;
  let inFlight = null;
  let lastHealthy = null;

  async function runChecks() {
    const started = performance.now();
    const timed = (fn) => runCheck(fn, checkTimeoutMs);

    const [server, configuration, database, authentication, logging, scheduler, memory, loop] =
      await Promise.all([
        timed(() => checkServer(context)),
        timed(() => checkConfiguration(context)),
        timed(() => checkDatabase(context)),
        timed(() => checkAuthentication(context)),
        timed(() => checkLogging(context)),
        timed(() => checkScheduler(context)),
        timed(() => checkMemory(context)),
        timed(() => checkEventLoop(context)),
      ]);
    const schema = await timed(() => checkSchema(context, database));

    const checks = {
      server,
      configuration,
      database,
      schema,
      authentication,
      logging,
      scheduler,
      memory,
      eventLoop: loop,
    };
    const failed = Object.keys(checks).filter((name) => checks[name].status === "fail");

    return {
      healthy: failed.length === 0,
      status: failed.length === 0 ? "pass" : "fail",
      failed,
      checkedAt: new Date().toISOString(),
      durationMs: round(performance.now() - started),
      application: {
        ...application,
        environment: config.nodeEnv,
        host: os.hostname(),
        pid: process.pid,
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
        startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
        timezone: config.timezone,
      },
      checks,
    };
  }

  function logChange(report) {
    if (report.healthy === lastHealthy) return;

    if (report.healthy) {
      logger.info(lastHealthy === null ? "[Health] All checks pass." : "[Health] All checks pass again.");
    } else {
      logger.warn(
        `[Health] Unhealthy: ${report.failed.join(", ")}.`,
        Object.fromEntries(report.failed.map((name) => [name, report.checks[name].message])),
      );
    }
    lastHealthy = report.healthy;
  }

  return {
    /** The latest report: from the last HEALTH_CACHE_MS, or a new one. Never throws. */
    async run() {
      if (cached && Date.now() - cachedAt < cacheMs) {
        return cached;
      }
      inFlight ??= runChecks()
        .then((report) => {
          cached = report;
          cachedAt = Date.now();
          logChange(report);
          return report;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },

    /** Stops the event-loop monitor. */
    close() {
      eventLoop.disable();
    },
  };
}

/** The Express handler for GET /health: 200 when healthy, 503 otherwise. */
export function createHealthHandler(health) {
  if (!health) throw new MissingDependencyError("health", "createHealthHandler");

  return async function healthHandler(req, res) {
    const report = await health.run();
    res.set("Cache-Control", "no-store");
    res.status(report.healthy ? 200 : 503).json(report);
  };
}

/* ---------- Helpers (module-private) ---------- */

async function runCheck(fn, timeoutMs) {
  const started = performance.now();
  let timer;

  try {
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ status: "fail", message: `The check did not finish within ${timeoutMs} ms.` }),
        timeoutMs,
      );
    });
    const result = await Promise.race([Promise.resolve().then(fn), timedOut]);
    return shape(result, started);
  } catch (err) {
    return shape({ status: "fail", message: `The check could not run: ${err?.message ?? err}` }, started);
  } finally {
    clearTimeout(timer);
  }
}

function shape({ status, message, details }, started) {
  return {
    status,
    message,
    durationMs: round(performance.now() - started),
    ...(details !== undefined && { details }),
  };
}

function readApplication() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
    return { name: pkg.name, version: pkg.version };
  } catch {
    return { name: null, version: null };
  }
}

function round(value) {
  return Math.round(value * 10) / 10;
}
