import fs from "node:fs";
import path from "node:path";
import { format, inspect } from "node:util";
import { DEFAULT_TIMEZONE, resolveLogDir } from "../config.js";
import { ConfigurationError } from "../errors.js";
import { formatLocalTime } from "./time.js";

/**
 * The application's logger. Use it instead of console.*:
 *
 *   logger.debug("[Database] SELECT ...");
 *   logger.info("[Server] Started");
 *   logger.warn("[RateLimit] Disabled");
 *   logger.error("[ErrorHandler] GET /users -> 500", err);
 *
 * The second argument is optional: an Error, an object or any other value.
 *
 * logger.request(record) is separate: BaseController (src/controllers/
 * baseController.js) uses it to record every request a controller handles,
 * in the controller log.
 *
 * Where logs go depends on NODE_ENV (set by configureLogger at startup):
 *
 *   development        everything is printed to the console; nothing is written to files
 *   any other value    nothing is printed to the console; everything is written to
 *                      LOG_DIR, one JSON object per line, two files per day (dated
 *                      in APP_TIMEZONE):
 *                        2026-12-21.log              the main log
 *                        controller-2026-12-21.log   the controller log (requests)
 *
 * Outside development the logger also takes over console.* and Node's own
 * warnings, so that output from any code or dependency is written to the log
 * files instead of the console.
 *
 * Until configureLogger() is called, entries are printed to the console if
 * NODE_ENV is "development" (for example in `npm run scripting`), and
 * otherwise kept in memory (the latest 1000, for example in tests) and
 * written out once the logger is configured.
 */

const LEVELS = Object.freeze(["debug", "info", "warn", "error"]);
const BUFFER_LIMIT = 1000;
const MAX_DEPTH = 8;

/** The log files: the main log, and the controller log of requests. */
const CHANNELS = Object.freeze({ main: "", controller: "controller-" });

let sink;
let currentMode;
let capturedOutput = null; // the console methods and warning listeners replaced in file mode

function write(level, message, details) {
  const entry = {
    time: new Date().toISOString(),
    level,
    message: String(message),
    ...(details !== undefined && { details: toLoggable(details) }),
    pid: process.pid,
  };
  sink.write(entry, details, "main");
}

/**
 * Writes one request record to the controller log. The level follows the
 * status: info below 400, warn for 4xx, error for 5xx (and for requests whose
 * client went away before the response).
 */
function writeRequest(record) {
  const status = record.status;
  const level = status === null || status >= 500 ? "error" : status >= 400 ? "warn" : "info";
  const entry = {
    time: new Date().toISOString(),
    level,
    message: describeRequest(record),
    ...toLoggable(record),
    pid: process.pid,
  };
  sink.write(entry, undefined, "controller");
}

export const logger = {
  debug: (message, details) => write("debug", message, details),
  info: (message, details) => write("info", message, details),
  warn: (message, details) => write("warn", message, details),
  error: (message, details) => write("error", message, details),
  /** One record per request handled by a controller; see BaseController. */
  request: (record) => writeRequest(record),
};

/** "GET /api/v1/users/7 -> 200 in 12.3 ms (users.getById, user 3)" */
function describeRequest({ method, path, status, durationMs, action, user, aborted }) {
  const outcome = aborted ? "client went away" : `${status}`;
  const who =
    user?.id != null
      ? `user ${user.id}`
      : user
        ? `role ${user.roleId ?? "unknown"}, no user id`
        : "not signed in";
  return `${method} ${path} -> ${outcome} in ${durationMs} ms (${action}, ${who})`;
}

/**
 * Sets where logs go. Called once at startup by src/server.js (and by each
 * job's worker thread through configureLoggerFromEnv).
 *
 * Throws ConfigurationError if, outside development, LOG_DIR is missing, is
 * not an absolute path, is inside the application folder, or cannot be
 * created or written to.
 */
export function configureLogger({ nodeEnv, logDir, timezone = DEFAULT_TIMEZONE } = {}) {
  let nextSink;
  let nextMode;

  if (nodeEnv === "development") {
    releaseOutput();
    nextSink = createConsoleSink();
    nextMode = "console";
  } else {
    const dir = resolveLogDir(logDir);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
    } catch (err) {
      throw new ConfigurationError(`LOG_DIR "${dir}" cannot be created or written to.`, {
        cause: err,
      });
    }
    nextSink = createFileSink(dir, timezone);
    nextMode = "file";
  }

  const pending = sink.drain?.() ?? [];
  sink = nextSink;
  currentMode = nextMode;

  if (nextMode === "file") {
    captureOutput();
  }

  for (const { entry, details, channel } of pending) {
    sink.write(entry, details, channel);
  }
}

/**
 * Outside development, holds console output and Node warnings in memory from
 * the very start, before LOG_DIR has been read, so that nothing printed while
 * the application is loading reaches the console. configureLogger() then
 * writes what was held to the log files. Called once, by
 * src/utils/holdStartupOutput.js, which src/server.js imports first.
 */
export function holdStartupOutput(nodeEnv = process.env.NODE_ENV) {
  if (nodeEnv !== "development" && currentMode === "buffer") {
    captureOutput();
  }
}

/** configureLogger from environment variables (NODE_ENV, LOG_DIR, APP_TIMEZONE). */
export function configureLoggerFromEnv(env = process.env) {
  configureLogger({
    nodeEnv: env.NODE_ENV,
    logDir: env.LOG_DIR,
    timezone: env.APP_TIMEZONE || DEFAULT_TIMEZONE,
  });
}

/**
 * Records why the server could not start, wherever that is still possible:
 *   1. the configured logger;
 *   2. otherwise the console in development, or LOG_DIR if it is usable;
 *   3. otherwise, when there is no usable log folder, one line on stderr, so
 *      the reason is not lost. This is the only console output outside
 *      development, and it never contains request or user data.
 */
export function reportStartupFailure(err, env = process.env) {
  const message = "[Server] Failed to start";

  if (currentMode !== "buffer") {
    logger.error(message, err);
    return;
  }

  try {
    configureLoggerFromEnv(env);
    logger.error(message, err);
    return;
  } catch {
    // No usable log destination: give console back and fall through to stderr.
    releaseOutput();
  }

  process.stderr.write(`${message}: ${err?.name ?? "Error"}: ${err?.message ?? err}\n`);
}

/** "console", "file" or "buffer" (not configured yet, outside development). */
export function loggerMode() {
  return currentMode;
}

/**
 * Where logs are going and whether writing them works, for the health check:
 *   { mode, logDir?, currentFile?, currentControllerFile?, unwrittenEntries?,
 *     failedWritesSinceStart?, lastWriteError? }
 * The file fields are present only when mode is "file"; the counts cover both files.
 */
export function loggerStatus() {
  return { mode: currentMode, ...(sink.status?.() ?? {}) };
}

/** Puts the logger back in its unconfigured state and gives console back. For tests. */
export function resetLogger() {
  releaseOutput();
  setInitialSink();
}

/** Before configuration: the console in development, otherwise memory. */
function setInitialSink() {
  if (process.env.NODE_ENV === "development") {
    sink = createConsoleSink();
    currentMode = "console";
  } else {
    sink = createBufferSink();
    currentMode = "buffer";
  }
}

/* ---------- Destinations (module-private) ---------- */

function createBufferSink() {
  let pending = [];
  return {
    write(entry, details, channel = "main") {
      pending.push({ entry, details, channel });
      if (pending.length > BUFFER_LIMIT) pending.shift();
    },
    drain() {
      const drained = pending;
      pending = [];
      return drained;
    },
  };
}

function createConsoleSink() {
  return {
    write(entry, details, channel = "main") {
      const print =
        entry.level === "error" ? console.error : entry.level === "warn" ? console.warn : console.log;
      const message = channel === "controller" ? `[Request] ${entry.message}` : entry.message;
      const head = `${formatLocalTime(entry.time)} ${entry.level.toUpperCase().padEnd(5)} ${message}`;

      if (details === undefined) {
        print(head);
      } else {
        print(head, inspect(details, { depth: MAX_DEPTH, colors: process.stdout.isTTY === true }));
      }
    },
  };
}

function createFileSink(dir, timezone) {
  const dateOf = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  let dropped = 0; // entries lost since the last successful write
  let failedWrites = 0; // entries lost since the logger was configured
  let lastWriteError = null;

  const fileFor = (channel, date) => path.join(dir, `${CHANNELS[channel]}${dateOf.format(date)}.log`);

  return {
    status() {
      const now = new Date();
      return {
        logDir: dir,
        currentFile: fileFor("main", now),
        currentControllerFile: fileFor("controller", now),
        unwrittenEntries: dropped,
        failedWritesSinceStart: failedWrites,
        lastWriteError,
      };
    },

    write(entry, details, channel = "main") {
      const file = fileFor(channel, new Date(entry.time));
      try {
        if (dropped > 0) {
          const note = {
            time: entry.time,
            level: "warn",
            message: `[Logger] ${dropped} earlier log entries could not be written.`,
            pid: process.pid,
          };
          fs.appendFileSync(file, `${JSON.stringify(note)}\n`);
          dropped = 0;
        }
        // Written synchronously, so entries are on disk even if the process exits next.
        fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
      } catch (err) {
        // The console may not be used here; count the loss and report it later.
        dropped += 1;
        failedWrites += 1;
        lastWriteError = { time: entry.time, code: err?.code ?? null, message: err?.message ?? String(err) };
      }
    },
  };
}

/* ---------- Console capture (module-private) ---------- */

function captureOutput() {
  if (capturedOutput) return;

  capturedOutput = {
    console: {
      log: console.log,
      info: console.info,
      debug: console.debug,
      warn: console.warn,
      error: console.error,
      trace: console.trace,
    },
    warningListeners: process.listeners("warning"),
  };

  const forward = (level) => (...args) => write(level, `[console] ${format(...args)}`);
  console.log = forward("info");
  console.info = forward("info");
  console.debug = forward("debug");
  console.warn = forward("warn");
  console.error = forward("error");
  console.trace = forward("debug");

  // Node prints warnings (deprecations and the like) to stderr through its own
  // listener; replace it so warnings are written to the log files instead.
  process.removeAllListeners("warning");
  process.on("warning", (warning) => write("warn", `[Process] ${warning.name}: ${warning.message}`, warning));
}

function releaseOutput() {
  if (!capturedOutput) return;

  Object.assign(console, capturedOutput.console);
  process.removeAllListeners("warning");
  for (const listener of capturedOutput.warningListeners) {
    process.on("warning", listener);
  }
  capturedOutput = null;
}

/* ---------- Serialisation (module-private) ---------- */

/** Turns any value into something JSON.stringify can write, keeping error details. */
function toLoggable(value, depth = 0, seen = new WeakSet()) {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "undefined") return undefined;
  if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
  if (typeof value === "symbol") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return `[Buffer ${value.length} bytes]`;
  if (depth >= MAX_DEPTH) return "[Too deep]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);

  if (value instanceof Error) {
    const error = { name: value.name, message: value.message, stack: value.stack };
    for (const [key, field] of Object.entries(value)) {
      error[key] = toLoggable(field, depth + 1, seen);
    }
    if (value.cause !== undefined) {
      error.cause = toLoggable(value.cause, depth + 1, seen);
    }
    return error;
  }

  if (Array.isArray(value)) {
    return value.map((item) => toLoggable(item, depth + 1, seen));
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, toLoggable(field, depth + 1, seen)]),
  );
}

setInitialSink();

export { LEVELS as LOG_LEVELS };
