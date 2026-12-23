import fs from "node:fs";
import os from "node:os";
import { performance } from "node:perf_hooks";
import v8 from "node:v8";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { MySqlTable } from "drizzle-orm/mysql-core";

/**
 * The individual health checks. Each one returns
 *   { status: "pass" | "fail" | "skip", message, details }
 * and never throws for an expected problem; src/health/index.js turns any
 * unexpected error or a check that takes too long into a "fail".
 *
 *   pass  this part works
 *   fail  this part does not work; the whole report is unhealthy
 *   skip  this part is not in use here (for example the scheduler is off),
 *         or could not be checked because a check it depends on failed
 */

/** The limits the checks use. Change them here if your project needs others. */
export const HEALTH_LIMITS = Object.freeze({
  /** Longest each health query may take. */
  queryTimeoutMs: 2000,
  /** Unhealthy when the JavaScript heap is fuller than this share of its limit. */
  heapUsedRatio: 0.9,
  /** Unhealthy when 1% of event-loop samples waited longer than this. */
  eventLoopDelayP99Ms: 1000,
  /** Unhealthy when the disk holding LOG_DIR has less than this share free. */
  diskFreeRatio: 0.01,
  /** How often the event-loop monitor samples, in milliseconds. */
  eventLoopResolutionMs: 20,
});

const pass = (message, details) => ({ status: "pass", message, details });
const fail = (message, details) => ({ status: "fail", message, details });
const skip = (message, details) => ({ status: "skip", message, details });

/* ---------- Server ---------- */

export function checkServer({ getServerState }) {
  const { listening, shuttingDown } = getServerState();
  const details = { listening, shuttingDown };

  if (shuttingDown) {
    return fail("The server is shutting down: it finishes the requests it has and takes no new work.", details);
  }
  if (!listening) {
    return fail("The HTTP server is not listening.", details);
  }
  return pass("Accepting requests.", details);
}

/* ---------- Configuration ---------- */

export function checkConfiguration({ config, database }) {
  const jwt = config.jwt ?? {};
  const details = {
    environment: config.nodeEnv,
    port: config.port,
    apiPrefix: config.apiPrefix,
    corsOrigin: describeCors(config.corsOrigin),
    trustProxy: config.trustProxy,
    timezone: config.timezone,
    locale: config.locale,
    logDir: config.logDir,
    rateLimit: describeRateLimit(config.rateLimit),
    loginRateLimit: describeRateLimit(config.loginRateLimit),
    loginSlowdown: config.loginSlowdown && {
      enabled: config.loginSlowdown.maxDelaySeconds > 0,
      afterFailures: config.loginSlowdown.afterFailures,
      maxDelaySeconds: config.loginSlowdown.maxDelaySeconds,
    },
    authentication: {
      developmentBypass: Boolean(config.authDevBypass),
      staticApiTokens: config.apiTokens?.length ?? 0,
      issuer: jwt.issuer,
      audience: jwt.audience,
      accessTokenMinutes: jwt.accessTokenSeconds / 60,
      refreshTokenDays: jwt.refreshTokenSeconds / 86_400,
    },
    schedulerEnabled: Boolean(config.schedulerEnabled),
    database: {
      mode: database.mode,
      host: database.target?.host,
      port: database.target?.port,
      name: database.target?.database,
      connectionLimit: database.limits?.connectionLimit,
      queueLimit: database.limits?.queueLimit,
      queryTimeoutSeconds: database.limits ? database.limits.queryTimeoutMs / 1000 : undefined,
    },
  };

  if (config.authDevBypass && config.nodeEnv !== "development") {
    return fail(
      "AUTH_DEV_BYPASS is on outside development: every request without a token is treated as an admin.",
      details,
    );
  }
  return pass("Settings are loaded and valid. No secrets are shown.", details);
}

function describeCors(origin) {
  if (origin === "*" || origin === true) return "any";
  if (Array.isArray(origin)) return origin;
  if (typeof origin === "string" && origin) return [origin];
  return "none";
}

function describeRateLimit(limit) {
  if (!limit) return undefined;
  return {
    enabled: limit.max > 0,
    maxRequests: limit.max,
    windowSeconds: limit.windowMs / 1000,
  };
}

/* ---------- Database ---------- */

export async function checkDatabase({ database }) {
  const { mode, pool, limits, target } = database;
  const details = {
    mode,
    host: target?.host,
    port: target?.port,
    connectionPool: poolStats(pool, limits),
  };

  if (mode === "mock") {
    return fail(
      "DB_MODE=mock: no database is connected, so nothing can be stored. Set DB_MODE=mysql.",
      details,
    );
  }

  try {
    const started = performance.now();
    await query(pool, "SELECT 1 AS ok");
    const roundTripMs = round(performance.now() - started);

    const [info] = await query(pool, "SELECT VERSION() AS version, DATABASE() AS name");

    return pass(`Connected to MySQL ${info?.version}; a query took ${roundTripMs} ms.`, {
      ...details,
      roundTripMs,
      serverVersion: info?.version ?? null,
      name: info?.name ?? null,
      queryLimits: await serverQueryLimits(pool, limits),
      connectionPool: poolStats(pool, limits),
    });
  } catch (err) {
    return fail(`The database did not answer: ${describeError(err)}`, {
      ...details,
      error: { code: err?.code ?? err?.cause?.code ?? null, message: describeError(err) },
    });
  }
}

/**
 * The time limits MySQL applies on this connection (set by src/db/limits.js).
 * Not part of pass or fail: the client-side timeout applies either way.
 */
async function serverQueryLimits(pool, limits) {
  const expectedMs = limits?.queryTimeoutMs;
  try {
    const [row] = await query(
      pool,
      "SELECT @@SESSION.max_execution_time AS maxExecutionTimeMs, " +
        "@@SESSION.innodb_lock_wait_timeout AS lockWaitTimeoutSeconds",
    );
    const maxExecutionTimeMs = Number(row?.maxExecutionTimeMs);
    const lockWaitTimeoutSeconds = Number(row?.lockWaitTimeoutSeconds);
    return {
      clientTimeoutMs: expectedMs,
      maxExecutionTimeMs,
      lockWaitTimeoutSeconds,
      appliedOnServer:
        maxExecutionTimeMs === expectedMs &&
        lockWaitTimeoutSeconds === Math.max(1, Math.ceil(expectedMs / 1000)),
    };
  } catch (err) {
    return { clientTimeoutMs: expectedMs, appliedOnServer: false, reason: describeError(err) };
  }
}

/**
 * Connection counts. mysql2 does not publish these, so they are read from its
 * internals; each is null if a future mysql2 version changes them.
 */
function poolStats(pool, limits) {
  const core = pool?.pool; // the callback pool inside mysql2's promise pool
  const size = (queue) => (typeof queue?.length === "number" ? queue.length : null);
  const open = size(core?._allConnections);
  const idle = size(core?._freeConnections);

  return {
    connectionLimit: limits?.connectionLimit,
    queueLimit: limits?.queueLimit,
    open,
    idle,
    inUse: open !== null && idle !== null ? open - idle : null,
    waiting: size(core?._connectionQueue),
  };
}

/* ---------- Schema (migrations) ---------- */

export async function checkSchema({ database }, databaseResult) {
  if (database.mode === "mock") {
    return skip("Needs a real database (DB_MODE=mysql).");
  }
  if (databaseResult?.status !== "pass") {
    return skip("Not checked, because the database check failed.");
  }

  const expected = expectedTables(database.schema);
  const rows = await query(
    database.pool,
    "SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName " +
      "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()",
  );

  const actual = new Map();
  for (const { tableName, columnName } of rows) {
    if (!actual.has(tableName)) actual.set(tableName, new Set());
    actual.get(tableName).add(columnName);
  }

  const missingTables = expected.filter((table) => !actual.has(table.name)).map((table) => table.name);
  const missingColumns = expected
    .filter((table) => actual.has(table.name))
    .flatMap((table) =>
      table.columns
        .filter((column) => !actual.get(table.name).has(column))
        .map((column) => `${table.name}.${column}`),
    );

  const columnCount = expected.reduce((total, table) => total + table.columns.length, 0);
  const details = {
    tables: expected.map((table) => ({
      name: table.name,
      columns: table.columns.length,
      present: actual.has(table.name),
    })),
    missingTables,
    missingColumns,
  };

  if (missingTables.length || missingColumns.length) {
    const parts = [
      missingTables.length && `${missingTables.length} table(s): ${missingTables.join(", ")}`,
      missingColumns.length && `${missingColumns.length} column(s): ${missingColumns.join(", ")}`,
    ].filter(Boolean);
    return fail(
      `The database is missing ${parts.join("; ")}. Apply the migrations (npm run db:migrate).`,
      details,
    );
  }

  return pass(
    `All ${expected.length} tables and ${columnCount} columns the code uses exist.`,
    details,
  );
}

/** Every table in the Drizzle schema, with its column names as stored in MySQL. */
function expectedTables(schema = {}) {
  const tables = new Map();
  for (const value of Object.values(schema)) {
    if (is(value, MySqlTable)) {
      tables.set(getTableName(value), {
        name: getTableName(value),
        columns: Object.values(getTableColumns(value)).map((column) => column.name),
      });
    }
  }
  return [...tables.values()];
}

/* ---------- Authentication ---------- */

export async function checkAuthentication({ tokens, config }) {
  const jwt = config.jwt ?? {};
  const details = {
    algorithm: "HS256",
    issuer: jwt.issuer,
    audience: jwt.audience,
    accessTokenMinutes: jwt.accessTokenSeconds / 60,
    refreshTokenDays: jwt.refreshTokenSeconds / 86_400,
  };

  try {
    // Signed and checked in memory only; the token is never sent anywhere.
    const token = await tokens.signAccessToken({ id: 1 });
    const { userId } = await tokens.verifyAccessToken(token);
    if (userId !== 1) {
      return fail("An access token did not survive signing and checking.", details);
    }
    return pass("Access tokens can be signed and checked.", details);
  } catch (err) {
    return fail(`Access tokens cannot be signed or checked: ${describeError(err)}`, details);
  }
}

/* ---------- Logging ---------- */

export function checkLogging({ getLoggerStatus }) {
  const status = getLoggerStatus();

  if (status.mode === "console") {
    return pass("Development: logs are printed to the console.", { mode: status.mode });
  }
  if (status.mode !== "file") {
    return fail("The logger is not configured, so log entries are only kept in memory.", {
      mode: status.mode,
    });
  }

  const details = { ...status, disk: diskSpace(status.logDir) };

  try {
    fs.accessSync(status.logDir, fs.constants.W_OK);
  } catch (err) {
    return fail(`LOG_DIR cannot be written to (${err.code ?? err.message}).`, details);
  }
  if (status.unwrittenEntries > 0) {
    return fail(
      `${status.unwrittenEntries} log entr${status.unwrittenEntries === 1 ? "y" : "ies"} could not be written since the last successful write.`,
      details,
    );
  }
  if (details.disk && details.disk.freeRatio < HEALTH_LIMITS.diskFreeRatio) {
    return fail(`The disk holding LOG_DIR is almost full: ${details.disk.freePercent}% free.`, details);
  }
  return pass(`Writing to ${status.currentFile}.`, details);
}

function diskSpace(dir) {
  try {
    const { bsize, blocks, bavail } = fs.statfsSync(dir);
    const total = bsize * blocks;
    const free = bsize * bavail;
    return {
      freeMB: megabytes(free),
      totalMB: megabytes(total),
      freePercent: round((free / total) * 100),
      freeRatio: free / total,
    };
  } catch {
    return null;
  }
}

/* ---------- Scheduler ---------- */

export function checkScheduler({ config, getSchedulerStatus }) {
  const status = getSchedulerStatus();
  const details = {
    enabled: Boolean(config.schedulerEnabled),
    running: status.running,
    timezone: status.timezone,
    jobs: status.jobs,
  };

  if (!config.schedulerEnabled) {
    return skip(
      "SCHEDULER_ENABLED is not true, so no scheduled jobs run on this server, including the nightly deletion of expired refresh tokens.",
      details,
    );
  }
  if (!status.running) {
    return fail("SCHEDULER_ENABLED is true, but the scheduler is not running.", details);
  }

  const failed = status.jobs.filter((job) => job.lastResult === "failed").map((job) => job.name);
  const summary = `Running ${status.jobs.length} job(s).`;
  return pass(
    failed.length ? `${summary} The last run of ${failed.join(", ")} failed; see details.` : summary,
    details,
  );
}

/* ---------- Memory ---------- */

export function checkMemory() {
  const heap = v8.getHeapStatistics();
  const usage = process.memoryUsage();
  const ratio = heap.used_heap_size / heap.heap_size_limit;
  const percent = round(ratio * 100);

  const details = {
    heapUsedMB: megabytes(heap.used_heap_size),
    heapLimitMB: megabytes(heap.heap_size_limit),
    heapUsedPercent: percent,
    heapUsedLimitPercent: HEALTH_LIMITS.heapUsedRatio * 100,
    rssMB: megabytes(usage.rss),
    externalMB: megabytes(usage.external),
    arrayBuffersMB: megabytes(usage.arrayBuffers),
    systemFreeMB: megabytes(os.freemem()),
    systemTotalMB: megabytes(os.totalmem()),
  };

  if (ratio > HEALTH_LIMITS.heapUsedRatio) {
    return fail(`The JavaScript heap is ${percent}% full; the process may soon run out of memory.`, details);
  }
  return pass(`The JavaScript heap is ${percent}% full.`, details);
}

/* ---------- Event loop ---------- */

/**
 * How long callbacks waited for the event loop since the previous check.
 * The monitor reports the time between samples, so the sampling interval is
 * subtracted to get the delay itself.
 */
export function checkEventLoop({ eventLoop }) {
  const resolution = HEALTH_LIMITS.eventLoopResolutionMs;
  const delay = (nanoseconds) => Math.max(0, round(nanoseconds / 1e6 - resolution));
  const limit = HEALTH_LIMITS.eventLoopDelayP99Ms;

  if (!eventLoop || !eventLoop.count) {
    return pass("No measurements yet.", { samples: 0, limitP99Ms: limit });
  }

  const details = {
    samples: eventLoop.count,
    meanMs: delay(eventLoop.mean),
    p50Ms: delay(eventLoop.percentile(50)),
    p99Ms: delay(eventLoop.percentile(99)),
    maxMs: delay(eventLoop.max),
    limitP99Ms: limit,
    measuredSince: "the previous health check",
  };
  eventLoop.reset();

  if (details.p99Ms > limit) {
    return fail(
      `The event loop was blocked: 1% of samples waited ${details.p99Ms} ms or more (limit ${limit} ms). Something is doing slow synchronous work.`,
      details,
    );
  }
  return pass(`Responsive: 99% of samples waited ${details.p99Ms} ms or less.`, details);
}

/* ---------- Helpers ---------- */

async function query(pool, sql) {
  const [rows] = await pool.query({ sql, timeout: HEALTH_LIMITS.queryTimeoutMs });
  return rows;
}

function describeError(err) {
  return err?.cause?.message || err?.message || String(err);
}

function megabytes(bytes) {
  return round(bytes / 1024 / 1024);
}

function round(value) {
  return Math.round(value * 10) / 10;
}
