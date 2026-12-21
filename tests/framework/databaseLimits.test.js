/**
 * FRAMEWORK TEST: the query time limits in src/db/limits.js.
 *
 * Real Drizzle queries are sent through the timeout wrapper to a fake mysql2
 * pool that records what it receives. No database is used, and
 * src/db/index.js is never imported.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";

import {
  addTimeout,
  isPoolQueueFull,
  isQueryTimeout,
  limitServerQueryTime,
  withQueryTimeout,
} from "../../src/db/limits.js";
import * as usersSchema from "../../src/db/schema/users.js";
import { logger } from "../../src/utils/logger.js";

const { users } = usersSchema;
const TIMEOUT_MS = 5000;

/** A stand-in for a mysql2 promise pool that records every query. */
function fakePool() {
  const calls = [];
  const listeners = [];

  const connection = {
    released: false,
    async query(options, params) {
      calls.push({ on: "connection", options, params });
      return [[], []];
    },
    release() {
      connection.released = true;
    },
  };

  const pool = {
    calls,
    listeners,
    connection,
    ended: false,
    async query(options, params) {
      calls.push({ on: "pool", options, params });
      return [[], []];
    },
    async execute(options, params) {
      calls.push({ on: "pool-execute", options, params });
      return [[], []];
    },
    async getConnection() {
      return connection;
    },
    async end() {
      pool.ended = true;
    },
    on(event, listener) {
      listeners.push([event, listener]);
      return pool;
    },
  };

  return pool;
}

describe("withQueryTimeout", () => {
  test("every query Drizzle sends carries the timeout", async () => {
    const pool = fakePool();
    const db = drizzle(withQueryTimeout(pool, TIMEOUT_MS), { schema: usersSchema, mode: "default" });

    await db.select().from(users).where(eq(users.id, 7));
    await db.update(users).set({ name: "New Name" }).where(eq(users.id, 7));

    assert.equal(pool.calls.length, 2);
    for (const call of pool.calls) {
      assert.equal(call.options.timeout, TIMEOUT_MS);
      assert.match(call.options.sql, /`users`/);
      assert.equal(typeof call.options.typeCast, "function"); // Drizzle's own options are kept
    }
    assert.deepEqual(pool.calls[0].params, [7]);
  });

  test("queries inside a transaction carry it too, and the connection is released", async () => {
    const pool = fakePool();
    const db = drizzle(withQueryTimeout(pool, TIMEOUT_MS), { schema: usersSchema, mode: "default" });

    await db.transaction(async (tx) => {
      await tx.update(users).set({ roleId: 1 }).where(eq(users.id, 7));
    });

    const onConnection = pool.calls.filter((call) => call.on === "connection");
    assert.deepEqual(
      onConnection.map((call) => call.options.sql.split(" ")[0]),
      ["begin", "update", "commit"],
    );
    assert.ok(onConnection.every((call) => call.options.timeout === TIMEOUT_MS));
    assert.equal(pool.connection.released, true);
  });

  test("plain SQL strings and execute() get the timeout as well", async () => {
    const pool = fakePool();
    const wrapped = withQueryTimeout(pool, TIMEOUT_MS);

    await wrapped.query("SELECT 1");
    await wrapped.execute("SELECT ?", [2]);

    assert.deepEqual(pool.calls[0].options, { sql: "SELECT 1", timeout: TIMEOUT_MS });
    assert.deepEqual(pool.calls[1].options, { sql: "SELECT ?", timeout: TIMEOUT_MS });
    assert.deepEqual(pool.calls[1].params, [2]);
  });

  test("a query that sets its own timeout keeps it", () => {
    assert.equal(addTimeout({ sql: "SELECT 1", timeout: 60_000 }, TIMEOUT_MS).timeout, 60_000);
  });

  test("everything else is passed through unchanged", async () => {
    const pool = fakePool();
    const wrapped = withQueryTimeout(pool, TIMEOUT_MS);

    await wrapped.end();
    wrapped.on("connection", () => {});

    assert.equal(pool.ended, true);
    assert.equal(pool.listeners.length, 1);
    assert.ok("getConnection" in wrapped); // how Drizzle recognises a pool
    assert.equal(wrapped.promise, undefined); // so Drizzle never unwraps it
  });
});

describe("limitServerQueryTime", () => {
  function connectionThatRecords(failWith) {
    const statements = [];
    return {
      statements,
      query(sql, values, callback) {
        statements.push([sql, values]);
        callback(failWith);
      },
    };
  }

  test("tells MySQL to stop SELECTs and lock waits at the same limit, on every new connection", () => {
    const pool = fakePool();
    limitServerQueryTime(pool, 30_000);
    const [[event, onConnection]] = pool.listeners;
    const connection = connectionThatRecords(null);

    onConnection(connection);

    assert.equal(event, "connection");
    assert.deepEqual(connection.statements, [
      ["SET SESSION max_execution_time = ?", [30_000]],
      ["SET SESSION innodb_lock_wait_timeout = ?", [30]],
    ]);
  });

  test("rounds the lock wait up to whole seconds, at least 1", () => {
    const pool = fakePool();
    limitServerQueryTime(pool, 1500);
    const connection = connectionThatRecords(null);

    pool.listeners[0][1](connection);

    assert.deepEqual(connection.statements[1][1], [2]);
  });

  test("logs a warning, and carries on, if the database refuses a setting", (t) => {
    const warn = t.mock.method(logger, "warn", () => {});
    const pool = fakePool();
    limitServerQueryTime(pool, 30_000);
    const refused = Object.assign(new Error("Unknown system variable 'max_execution_time'"), {
      code: "ER_UNKNOWN_SYSTEM_VARIABLE",
    });

    pool.listeners[0][1](connectionThatRecords(refused));

    assert.equal(warn.mock.callCount(), 2);
    assert.match(warn.mock.calls[0].arguments[0], /client-side query timeout still applies/);
  });
});

describe("recognising timeouts and a full queue", () => {
  // Drizzle wraps driver errors, keeping the original as `cause`.
  const wrapped = (error) => new Error("Failed query: select ...", { cause: error });

  test("isQueryTimeout recognises every kind of timeout, wrapped or not", () => {
    assert.ok(isQueryTimeout({ code: "PROTOCOL_SEQUENCE_TIMEOUT" }));
    assert.ok(isQueryTimeout(wrapped({ code: "ER_QUERY_TIMEOUT", errno: 3024 })));
    assert.ok(isQueryTimeout(wrapped({ errno: 3024 })));
    assert.ok(isQueryTimeout(wrapped({ code: "ER_LOCK_WAIT_TIMEOUT", errno: 1205 })));
    assert.ok(!isQueryTimeout(wrapped({ code: "ER_DUP_ENTRY", errno: 1062 })));
    assert.ok(!isQueryTimeout(undefined));
  });

  test("isPoolQueueFull recognises mysql2's queue error, wrapped or not", () => {
    assert.ok(isPoolQueueFull(new Error("Queue limit reached.")));
    assert.ok(isPoolQueueFull(wrapped(new Error("Queue limit reached."))));
    assert.ok(!isPoolQueueFull(wrapped(new Error("Connection lost"))));
  });
});
