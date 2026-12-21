/**
 * FRAMEWORK TEST: the logger in src/utils/logger.js.
 *
 * Each test resets the logger, and the file tests use a fresh temporary
 * folder outside the application folder.
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  configureLogger,
  holdStartupOutput,
  logger,
  loggerMode,
  loggerStatus,
  reportStartupFailure,
  resetLogger,
} from "../../src/utils/logger.js";
import { ConfigurationError, DatabaseError } from "../../src/errors.js";
import { PROJECT_ROOT } from "../../src/config.js";

let logDir;

/** Every entry written to the log folder, across all its files. */
function readEntries() {
  if (!fs.existsSync(logDir)) return [];
  return fs
    .readdirSync(logDir)
    .sort()
    .flatMap((file) =>
      fs
        .readFileSync(path.join(logDir, file), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    );
}

/** Mocks console.log/warn/error and process.stderr.write; returns a call counter. */
function watchConsole(t) {
  const calls = [];
  for (const method of ["log", "warn", "error"]) {
    t.mock.method(console, method, (...args) => calls.push({ method, args }));
  }
  t.mock.method(process.stderr, "write", (...args) => {
    calls.push({ method: "stderr", args });
    return true;
  });
  return calls;
}

beforeEach(() => {
  resetLogger();
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), "logger-test-"));
});

afterEach(() => {
  resetLogger();
  fs.rmSync(logDir, { recursive: true, force: true });
});

describe("logger in development", () => {
  test("prints every level to the console, and writes no files", (t) => {
    const calls = watchConsole(t);
    configureLogger({ nodeEnv: "development", logDir });

    logger.debug("debug message");
    logger.info("info message");
    logger.warn("warn message");
    logger.error("error message", new Error("boom"));

    assert.equal(loggerMode(), "console");
    assert.deepEqual(
      calls.map((call) => call.method),
      ["log", "log", "warn", "error"],
    );
    assert.match(calls[3].args[0], /ERROR error message/);
    assert.match(calls[3].args[1], /Error: boom/);
    assert.deepEqual(fs.readdirSync(logDir), []);
  });

  test("does not need LOG_DIR to print", () => {
    assert.doesNotThrow(() => configureLogger({ nodeEnv: "development" }));
  });
});

describe("logger before it is configured", () => {
  test("prints in development straight away (for example in npm run scripting)", (t) => {
    const calls = watchConsole(t);
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    t.after(() => {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
      resetLogger();
    });
    resetLogger();

    logger.debug("[Database] select 1");

    assert.equal(loggerMode(), "console");
    assert.equal(calls.length, 1);
    assert.match(calls[0].args[0], /DEBUG \[Database\] select 1/);
  });

  test("keeps entries in memory otherwise (for example in tests)", (t) => {
    const calls = watchConsole(t);

    logger.info("kept quietly");

    assert.equal(loggerMode(), "buffer");
    assert.equal(calls.length, 0);
  });
});

describe("logger outside development", () => {
  for (const nodeEnv of ["production", "test"]) {
    test(`${nodeEnv}: prints nothing to the console and writes everything to LOG_DIR`, (t) => {
      const calls = watchConsole(t);
      configureLogger({ nodeEnv, logDir });

      logger.debug("debug message");
      logger.info("info message", { userId: 7 });
      logger.warn("warn message");
      logger.error("error message", new Error("boom"));

      assert.equal(loggerMode(), "file");
      assert.equal(calls.length, 0);
      const entries = readEntries();
      assert.deepEqual(
        entries.map((entry) => [entry.level, entry.message]),
        [
          ["debug", "debug message"],
          ["info", "info message"],
          ["warn", "warn message"],
          ["error", "error message"],
        ],
      );
      assert.deepEqual(entries[1].details, { userId: 7 });
    });
  }

  test("writes one JSON line per entry, with the full error, its fields and its cause", () => {
    configureLogger({ nodeEnv: "production", logDir });
    const cause = Object.assign(new Error("ER_LOCK_DEADLOCK"), { code: "ER_LOCK_DEADLOCK" });

    logger.error("[ErrorHandler] POST /users -> 500", new DatabaseError("Query failed", { code: "ER_LOCK_DEADLOCK", cause }));

    const [entry] = readEntries();
    assert.equal(entry.level, "error");
    assert.match(entry.time, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(entry.pid, process.pid);
    assert.equal(entry.details.name, "DatabaseError");
    assert.equal(entry.details.code, "ER_LOCK_DEADLOCK");
    assert.equal(entry.details.statusCode, 500);
    assert.match(entry.details.stack, /DatabaseError: Query failed/);
    assert.equal(entry.details.cause.message, "ER_LOCK_DEADLOCK");
  });

  test("names each file after the date in APP_TIMEZONE", (t) => {
    // 23:30 UTC on 21 December is already 22 December in Johannesburg (UTC+2).
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-21T23:30:00Z") });
    configureLogger({ nodeEnv: "production", logDir, timezone: "Africa/Johannesburg" });

    logger.info("late-night entry");

    assert.deepEqual(fs.readdirSync(logDir), ["2026-12-22.log"]);
  });

  test("captures console.* calls from any code into the log files", (t) => {
    configureLogger({ nodeEnv: "production", logDir });
    const stderr = [];
    t.mock.method(process.stderr, "write", (chunk) => {
      stderr.push(chunk);
      return true;
    });

    console.log("from a dependency", { id: 1 });
    console.error("something went wrong");

    assert.equal(stderr.length, 0);
    const entries = readEntries();
    assert.equal(entries[0].level, "info");
    assert.match(entries[0].message, /^\[console\] from a dependency \{ id: 1 \}$/);
    assert.equal(entries[1].level, "error");
  });

  test("gives console back when the logger is reset", () => {
    const original = console.log;
    configureLogger({ nodeEnv: "production", logDir });
    assert.notEqual(console.log, original);

    resetLogger();

    assert.equal(console.log, original);
  });

  test("writes entries logged before it was configured", () => {
    logger.info("logged during start-up, before configuration");

    configureLogger({ nodeEnv: "production", logDir });

    assert.equal(readEntries()[0].message, "logged during start-up, before configuration");
  });

  test("handles circular objects and unusual values", () => {
    configureLogger({ nodeEnv: "production", logDir });
    const looped = { name: "loop" };
    looped.self = looped;

    logger.info("odd values", { looped, big: 10n, when: new Date(0), fn: function named() {} });

    const [entry] = readEntries();
    assert.equal(entry.details.looped.self, "[Circular]");
    assert.equal(entry.details.big, "10");
    assert.equal(entry.details.when, "1970-01-01T00:00:00.000Z");
    assert.equal(entry.details.fn, "[Function named]");
  });
});

describe("the controller log (logger.request)", () => {
  const RECORD = {
    requestId: "3f2a6c1e-0000-4000-8000-000000000001",
    method: "GET",
    path: "/api/v1/users/7",
    status: 200,
    durationMs: 12.3,
    action: "users.getById",
    user: { id: 3, roleId: 2 },
    ip: "10.0.0.8",
  };

  const linesOf = (file) =>
    fs.existsSync(path.join(logDir, file))
      ? fs
          .readFileSync(path.join(logDir, file), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];

  test("outside development, writes each request to its own daily file next to the main log", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-21T08:00:00Z") });
    configureLogger({ nodeEnv: "production", logDir, timezone: "Africa/Johannesburg" });

    logger.request(RECORD);
    logger.info("an ordinary entry");

    const [entry] = linesOf("controller-2026-12-21.log");
    assert.equal(entry.level, "info");
    assert.equal(entry.message, "GET /api/v1/users/7 -> 200 in 12.3 ms (users.getById, user 3)");
    assert.equal(entry.requestId, RECORD.requestId);
    assert.deepEqual(entry.user, { id: 3, roleId: 2 });
    assert.equal(entry.status, 200);
    assert.deepEqual(
      linesOf("2026-12-21.log").map((line) => line.message),
      ["an ordinary entry"],
    );
  });

  test("chooses the level from the status", () => {
    configureLogger({ nodeEnv: "production", logDir });

    logger.request({ ...RECORD, status: 201 });
    logger.request({ ...RECORD, status: 404 });
    logger.request({ ...RECORD, status: 503 });
    logger.request({ ...RECORD, status: null, aborted: true });

    const file = fs.readdirSync(logDir).find((name) => name.startsWith("controller-"));
    assert.deepEqual(
      linesOf(file).map((line) => line.level),
      ["info", "warn", "error", "error"],
    );
    assert.match(linesOf(file)[3].message, /client went away/);
  });

  test("in development, prints one readable line and writes no file", (t) => {
    const calls = watchConsole(t);
    configureLogger({ nodeEnv: "development", logDir });

    logger.request({ ...RECORD, user: null });

    assert.equal(calls.length, 1);
    assert.match(
      calls[0].args[0],
      /INFO {2}\[Request\] GET \/api\/v1\/users\/7 -> 200 in 12\.3 ms \(users\.getById, not signed in\)$/,
    );
    assert.deepEqual(fs.readdirSync(logDir), []);
  });

  test("requests logged before configuration go to the controller file", () => {
    logger.request(RECORD);

    configureLogger({ nodeEnv: "production", logDir });

    const files = fs.readdirSync(logDir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^controller-\d{4}-\d{2}-\d{2}\.log$/);
  });

  test("the status for the health check names both files", () => {
    configureLogger({ nodeEnv: "production", logDir });

    const status = loggerStatus();

    assert.match(status.currentFile, /\d{4}-\d{2}-\d{2}\.log$/);
    assert.match(status.currentControllerFile, /controller-\d{4}-\d{2}-\d{2}\.log$/);
  });
});

describe("holdStartupOutput", () => {
  test("outside development, holds console output until LOG_DIR is known, then writes it there", async (t) => {
    const stderr = [];
    t.mock.method(process.stderr, "write", (chunk) => {
      stderr.push(chunk);
      return true;
    });

    holdStartupOutput("production");
    console.log("printed by a module while loading");
    process.emitWarning("A deprecation while loading", "DeprecationWarning");
    await new Promise((resolve) => setImmediate(resolve)); // Node emits warnings on the next tick.

    assert.equal(stderr.length, 0);
    assert.deepEqual(fs.readdirSync(logDir), []);

    configureLogger({ nodeEnv: "production", logDir });

    const messages = readEntries().map((entry) => entry.message);
    assert.ok(messages.includes("[console] printed by a module while loading"));
    assert.ok(messages.includes("[Process] DeprecationWarning: A deprecation while loading"));
    assert.equal(stderr.length, 0);
  });

  test("does nothing in development", () => {
    const original = console.log;

    holdStartupOutput("development");

    assert.equal(console.log, original);
    assert.equal(loggerMode(), "buffer");
  });

  test("gives console back if the server then fails without a usable LOG_DIR", (t) => {
    const original = console.log;
    holdStartupOutput("production");
    t.mock.method(process.stderr, "write", () => true);

    reportStartupFailure(new ConfigurationError("LOG_DIR must be set"), { NODE_ENV: "production" });

    assert.equal(console.log, original);
  });
});

describe("configureLogger refuses an unusable LOG_DIR", () => {
  test("missing", () => {
    assert.throws(() => configureLogger({ nodeEnv: "production" }), {
      name: ConfigurationError.name,
      message: /LOG_DIR must be set/,
    });
  });

  test("inside the application folder", () => {
    assert.throws(
      () => configureLogger({ nodeEnv: "production", logDir: path.join(PROJECT_ROOT, "logs") }),
      /outside the application folder/,
    );
  });

  test("a path that cannot be created (it is a file)", () => {
    const file = path.join(logDir, "not-a-folder");
    fs.writeFileSync(file, "");

    assert.throws(
      () => configureLogger({ nodeEnv: "production", logDir: file }),
      /cannot be created or written to/,
    );
  });

  test("leaves the logger unconfigured after a failure", () => {
    assert.throws(() => configureLogger({ nodeEnv: "production" }));

    assert.equal(loggerMode(), "buffer");
  });
});

describe("reportStartupFailure", () => {
  test("writes the reason to LOG_DIR when it is usable, without using the console", (t) => {
    const calls = watchConsole(t);

    reportStartupFailure(new ConfigurationError("JWT_SECRET must be set"), {
      NODE_ENV: "production",
      LOG_DIR: logDir,
    });

    assert.equal(calls.length, 0);
    const [entry] = readEntries();
    assert.equal(entry.message, "[Server] Failed to start");
    assert.equal(entry.details.message, "JWT_SECRET must be set");
  });

  test("prints to the console in development", (t) => {
    const calls = watchConsole(t);

    reportStartupFailure(new ConfigurationError("JWT_SECRET must be set"), {
      NODE_ENV: "development",
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "error");
  });

  test("falls back to one line on stderr when there is no usable log folder", (t) => {
    const calls = watchConsole(t);

    reportStartupFailure(new ConfigurationError("LOG_DIR must be set"), { NODE_ENV: "production" });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "stderr");
    assert.equal(
      calls[0].args[0],
      "[Server] Failed to start: ConfigurationError: LOG_DIR must be set\n",
    );
  });
});
