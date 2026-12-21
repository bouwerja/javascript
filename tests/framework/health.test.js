/**
 * FRAMEWORK TEST: the health check (src/health/) and GET /health.
 *
 * The database is a fake mysql2 pool that answers the health queries; the
 * table definitions are the real ones. src/db/index.js is never imported.
 */
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import { getTableColumns, getTableName } from "drizzle-orm";

import { createHealthCheck } from "../../src/health/index.js";
import { checkEventLoop, HEALTH_LIMITS } from "../../src/health/checks.js";
import { createApp } from "../../src/app.js";
import { modelClasses } from "../../src/register.js";
import { createTokenService } from "../../src/utils/tokens.js";
import { logger } from "../../src/utils/logger.js";
import * as eventLogSchema from "../../src/db/schema/eventLog.js";
import * as usersSchema from "../../src/db/schema/users.js";
import * as refreshTokensSchema from "../../src/db/schema/refreshTokens.js";
import { createInMemoryModel, TEST_JWT } from "../helpers/index.js";

const SCHEMA = { ...eventLogSchema, ...usersSchema, ...refreshTokensSchema };
const TABLES = [eventLogSchema.eventLog, usersSchema.users, refreshTokensSchema.refreshTokens];

const SECRET_API_TOKEN = "an-api-token-that-must-never-appear";
const CONFIG = Object.freeze({
  nodeEnv: "production",
  port: 3000,
  apiPrefix: "/api/v1",
  corsOrigin: false,
  trustProxy: 1,
  timezone: "Africa/Johannesburg",
  locale: "en-ZA",
  logDir: "/var/log/my-api",
  authDevBypass: false,
  apiTokens: [SECRET_API_TOKEN],
  schedulerEnabled: true,
  rateLimit: { max: 100, windowMs: 60_000 },
  loginRateLimit: { max: 10, windowMs: 900_000 },
  jwt: { ...TEST_JWT, refreshTokenSeconds: 7 * 86_400 },
});
const LIMITS = { connectionLimit: 10, queueLimit: 100, queryTimeoutMs: 30_000 };
const TARGET = { host: "db.internal", port: 3306, database: "app_db" };

const RUNNING_SCHEDULER = () => ({
  running: true,
  timezone: "Africa/Johannesburg",
  jobs: [
    {
      name: "delete-expired-refresh-tokens",
      schedule: "30 2 * * *",
      running: false,
      lastStartedAt: null,
      lastFinishedAt: null,
      lastResult: null,
      lastError: null,
    },
  ],
});

/** A fake mysql2 promise pool that answers the health queries. */
function fakePool({ missing = [], failWith, hang = false, limitsError } = {}) {
  const queries = [];
  const columnRows = TABLES.flatMap((table) =>
    Object.values(getTableColumns(table)).map((column) => ({
      tableName: getTableName(table),
      columnName: column.name,
    })),
  ).filter(
    (row) => !missing.includes(row.tableName) && !missing.includes(`${row.tableName}.${row.columnName}`),
  );

  return {
    queries,
    // mysql2's internal pool, which the health check reads connection counts from
    pool: { _allConnections: { length: 3 }, _freeConnections: { length: 2 }, _connectionQueue: { length: 0 } },
    async query({ sql, timeout }) {
      queries.push({ sql, timeout });
      if (hang) return new Promise(() => {});
      if (failWith) throw failWith;
      if (sql.startsWith("SELECT 1")) return [[{ ok: 1 }], []];
      if (sql.includes("VERSION()")) return [[{ version: "8.0.40", name: "app_db" }], []];
      if (sql.includes("@@SESSION")) {
        if (limitsError) throw limitsError;
        return [[{ maxExecutionTimeMs: 30_000, lockWaitTimeoutSeconds: 30 }], []];
      }
      if (sql.includes("information_schema")) return [columnRows, []];
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
}

let created = [];

/** A health check with everything working, unless the options say otherwise. */
function setup({ pool = fakePool(), mode = "mysql", config = {}, ...options } = {}) {
  const health = createHealthCheck({
    config: { ...CONFIG, ...config },
    database: { mode, pool, schema: SCHEMA, limits: LIMITS, target: TARGET },
    tokens: createTokenService(TEST_JWT),
    getSchedulerStatus: RUNNING_SCHEDULER,
    getLoggerStatus: () => ({ mode: "console" }),
    application: { name: "test-api", version: "1.2.3" },
    cacheMs: 0,
    ...options,
  });
  created.push(health);
  return { health, pool };
}

afterEach(() => {
  created.forEach((health) => health.close());
  created = [];
});

describe("health report", () => {
  test("is healthy only when every check passes", async () => {
    const { health } = setup();

    const report = await health.run();

    assert.equal(report.healthy, true);
    assert.equal(report.status, "pass");
    assert.deepEqual(report.failed, []);
    for (const [name, check] of Object.entries(report.checks)) {
      assert.equal(check.status, "pass", `${name}: ${check.message}`);
      assert.equal(typeof check.message, "string");
      assert.equal(typeof check.durationMs, "number");
    }
  });

  test("describes the application, and every check, in detail", async () => {
    const { health } = setup();

    const report = await health.run();

    assert.deepEqual(Object.keys(report.checks), [
      "server",
      "configuration",
      "database",
      "schema",
      "authentication",
      "logging",
      "scheduler",
      "memory",
      "eventLoop",
    ]);
    assert.equal(report.application.name, "test-api");
    assert.equal(report.application.version, "1.2.3");
    assert.equal(report.application.environment, "production");
    assert.equal(report.application.host, os.hostname());
    assert.equal(report.application.pid, process.pid);
    assert.match(report.checkedAt, /^\d{4}-\d{2}-\d{2}T/);

    const database = report.checks.database.details;
    assert.equal(database.serverVersion, "8.0.40");
    assert.deepEqual(database.connectionPool, {
      connectionLimit: 10,
      queueLimit: 100,
      open: 3,
      idle: 2,
      inUse: 1,
      waiting: 0,
    });
    assert.equal(database.queryLimits.appliedOnServer, true);
    assert.equal(report.checks.configuration.details.authentication.staticApiTokens, 1);
  });

  test("never contains secrets", async () => {
    const { health } = setup();

    const text = JSON.stringify(await health.run());

    assert.doesNotMatch(text, new RegExp(TEST_JWT.secret));
    assert.doesNotMatch(text, new RegExp(SECRET_API_TOKEN));
    assert.doesNotMatch(text, /password/i);
  });

  test("health queries use their own short timeout", async () => {
    const { health, pool } = setup();

    await health.run();

    assert.ok(pool.queries.every((q) => q.timeout === HEALTH_LIMITS.queryTimeoutMs));
  });
});

describe("each check fails the report when its part does not work", () => {
  test("mock database: unhealthy, and the schema is not checked", async () => {
    const { health } = setup({ mode: "mock" });

    const report = await health.run();

    assert.equal(report.healthy, false);
    assert.deepEqual(report.failed, ["database"]);
    assert.match(report.checks.database.message, /DB_MODE=mock/);
    assert.equal(report.checks.schema.status, "skip");
  });

  test("database unreachable: says why", async () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:3306"), { code: "ECONNREFUSED" });
    const { health } = setup({ pool: fakePool({ failWith: refused }) });

    const report = await health.run();

    assert.deepEqual(report.failed, ["database"]);
    assert.match(report.checks.database.message, /ECONNREFUSED/);
    assert.equal(report.checks.database.details.error.code, "ECONNREFUSED");
    assert.equal(report.checks.schema.status, "skip");
  });

  test("a migration not applied: lists the missing table and column", async () => {
    const { health } = setup({ pool: fakePool({ missing: ["event_log", "refresh_tokens.used_at"] }) });

    const report = await health.run();

    assert.deepEqual(report.failed, ["schema"]);
    assert.deepEqual(report.checks.schema.details.missingTables, ["event_log"]);
    assert.deepEqual(report.checks.schema.details.missingColumns, ["refresh_tokens.used_at"]);
    assert.match(report.checks.schema.message, /npm run db:migrate/);
  });

  test("a check that hangs fails after the time limit, and the report still arrives", async () => {
    const { health } = setup({ pool: fakePool({ hang: true }), checkTimeoutMs: 50 });

    const report = await health.run();

    assert.deepEqual(report.failed, ["database"]);
    assert.equal(report.checks.database.message, "The check did not finish within 50 ms.");
  });

  test("development bypass on outside development", async () => {
    const { health } = setup({ config: { nodeEnv: "test", authDevBypass: true } });

    const report = await health.run();

    assert.deepEqual(report.failed, ["configuration"]);
    assert.match(report.checks.configuration.message, /AUTH_DEV_BYPASS/);
  });

  test("shutting down", async () => {
    const { health } = setup({ getServerState: () => ({ listening: true, shuttingDown: true }) });

    assert.deepEqual((await health.run()).failed, ["server"]);
  });

  test("scheduler enabled but not running", async () => {
    const { health } = setup({ getSchedulerStatus: () => ({ running: false, timezone: null, jobs: [] }) });

    assert.deepEqual((await health.run()).failed, ["scheduler"]);
  });

  test("log files cannot be written", async () => {
    const { health } = setup({
      getLoggerStatus: () => ({ mode: "file", logDir: os.tmpdir(), unwrittenEntries: 3 }),
    });

    const report = await health.run();

    assert.deepEqual(report.failed, ["logging"]);
    assert.match(report.checks.logging.message, /3 log entries could not be written/);
  });

  test("LOG_DIR is not writable", async () => {
    const { health } = setup({
      getLoggerStatus: () => ({ mode: "file", logDir: "/no/such/folder/for/logs", unwrittenEntries: 0 }),
    });

    assert.deepEqual((await health.run()).failed, ["logging"]);
  });

  test("the event loop is blocked", () => {
    const histogram = {
      count: 100,
      mean: 60e6,
      max: 1_500e6,
      percentile: (p) => (p === 99 ? 1_300e6 : 21e6),
      reset() {},
    };

    const result = checkEventLoop({ eventLoop: histogram });

    assert.equal(result.status, "fail");
    assert.equal(result.details.p99Ms, 1_280); // the 20 ms sampling interval is not delay
  });
});

describe("what does not fail the report", () => {
  test("the scheduler switched off on purpose is skipped, not failed", async () => {
    const { health } = setup({ config: { schedulerEnabled: false } });

    const report = await health.run();

    assert.equal(report.healthy, true);
    assert.equal(report.checks.scheduler.status, "skip");
    assert.match(report.checks.scheduler.message, /SCHEDULER_ENABLED/);
  });

  test("a job whose last run failed is reported, but the scheduler still passes", async () => {
    const lastRunFailed = () => {
      const status = RUNNING_SCHEDULER();
      status.jobs[0] = { ...status.jobs[0], lastResult: "failed", lastError: "Query inactivity timeout" };
      return status;
    };
    const { health } = setup({ getSchedulerStatus: lastRunFailed });

    const report = await health.run();

    assert.equal(report.checks.scheduler.status, "pass");
    assert.match(report.checks.scheduler.message, /last run of delete-expired-refresh-tokens failed/);
  });

  test("MySQL refusing the server-side time limits is reported, not failed", async () => {
    const unknown = new Error("Unknown system variable 'max_execution_time'");
    const { health } = setup({ pool: fakePool({ limitsError: unknown }) });

    const report = await health.run();

    assert.equal(report.healthy, true);
    assert.equal(report.checks.database.details.queryLimits.appliedOnServer, false);
  });

  test("logs printed to the console in development", async () => {
    const { health } = setup({ config: { nodeEnv: "development" } });

    assert.equal((await health.run()).checks.logging.status, "pass");
  });
});

describe("running the checks", () => {
  test("reuses a report for a short time, so a flood of requests cannot load the database", async () => {
    const { health, pool } = setup({ cacheMs: 60_000 });

    const first = await health.run();
    const queriesAfterFirst = pool.queries.length;
    const [second, third] = await Promise.all([health.run(), health.run()]);

    assert.equal(second, first);
    assert.equal(third, first);
    assert.equal(pool.queries.length, queriesAfterFirst);
  });

  test("runs concurrent requests once", async () => {
    const { health, pool } = setup();

    const [a, b] = await Promise.all([health.run(), health.run()]);

    assert.equal(a, b);
    assert.equal(pool.queries.filter((q) => q.sql.startsWith("SELECT 1")).length, 1);
  });

  test("logs when the result changes, not on every check", async (t) => {
    const warn = t.mock.method(logger, "warn", () => {});
    const info = t.mock.method(logger, "info", () => {});
    const pool = fakePool();
    const { health } = setup({ pool });

    await health.run(); // healthy
    await health.run(); // healthy again: nothing logged
    pool.query = async () => {
      throw new Error("Connection lost");
    };
    await health.run(); // unhealthy
    await health.run(); // still unhealthy: nothing logged

    assert.deepEqual(
      info.mock.calls.map((call) => call.arguments[0]),
      ["[Health] All checks pass."],
    );
    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments[0], /\[Health\] Unhealthy: database/);
  });
});

describe("GET /health", () => {
  async function serve(health) {
    const models = Object.fromEntries(
      Object.entries(modelClasses).map(([key, ModelClass]) => [key, createInMemoryModel(ModelClass).model]),
    );
    const app = createApp({ models, config: { nodeEnv: "test", jwt: TEST_JWT }, health });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  test("responds 200 with the report when healthy, without a token, and is never cached", async (t) => {
    const { health } = setup();
    const server = await serve(health);
    t.after(server.close);

    const res = await fetch(`${server.url}/health`);
    const body = await res.json();

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(body.healthy, true);
  });

  test("responds 503 with the report when anything fails", async (t) => {
    const { health } = setup({ mode: "mock" });
    const server = await serve(health);
    t.after(server.close);

    const res = await fetch(`${server.url}/health`);
    const body = await res.json();

    assert.equal(res.status, 503);
    assert.equal(body.healthy, false);
    assert.deepEqual(body.failed, ["database"]);
  });

  test("is at the root, not under the API prefix", async (t) => {
    const { health } = setup();
    const server = await serve(health);
    t.after(server.close);

    // Under the API prefix it is an ordinary unknown route, so it needs a token first.
    const res = await fetch(`${server.url}/api/v1/health`);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).healthy, undefined);
  });
});
