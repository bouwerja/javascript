import { logger } from "../utils/logger.js";

/**
 * Query time limits for the MySQL connection pool (DB_QUERY_TIMEOUT_SECONDS).
 *
 * mysql2 has no pool-wide query timeout, only a `timeout` option on each
 * query, and enforces it in the client: the query fails with
 * PROTOCOL_SEQUENCE_TIMEOUT, but MySQL keeps running it. So the limit is
 * applied in two places:
 *
 *   withQueryTimeout()     every query sent through the pool, including
 *                          queries inside transactions, gets the `timeout`
 *                          option, so no request waits longer than the limit
 *   limitServerQueryTime() every new connection tells MySQL to stop a SELECT
 *                          (max_execution_time) or a wait for a row lock
 *                          (innodb_lock_wait_timeout) at the same limit, so
 *                          the database stops the work too
 *
 * The errors are turned into DatabaseTimeoutError and DatabaseBusyError by
 * BaseModel.runQuery(), using isQueryTimeout() and isPoolQueueFull() below.
 */

/**
 * Wraps a mysql2 promise pool (or connection) so that every query() and
 * execute() call carries `timeout: timeoutMs`, unless the call sets its own.
 * Connections from getConnection() (used by Drizzle for transactions) are
 * wrapped the same way. Everything else is passed through unchanged.
 */
export function withQueryTimeout(client, timeoutMs) {
  return new Proxy(client, {
    get(target, property) {
      if (property === "query" || property === "execute") {
        return (sql, ...rest) => target[property](addTimeout(sql, timeoutMs), ...rest);
      }
      if (property === "getConnection") {
        return async (...args) => withQueryTimeout(await target.getConnection(...args), timeoutMs);
      }
      // Drizzle calls .promise() on callback-style clients, which would skip
      // this wrapper. This client is already promise-based.
      if (property === "promise") {
        return undefined;
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The query in object form, with a timeout unless it already has one. */
export function addTimeout(sql, timeoutMs) {
  if (typeof sql === "string") {
    return { sql, timeout: timeoutMs };
  }
  if (sql && typeof sql === "object") {
    return { ...sql, timeout: sql.timeout ?? timeoutMs };
  }
  return sql;
}

/**
 * Tells MySQL to stop long work by itself, on every new connection of the pool:
 *   max_execution_time        stops a SELECT after timeoutMs (MySQL 5.7.8 and later)
 *   innodb_lock_wait_timeout  stops waiting for a locked row after the same time,
 *                             in whole seconds
 * mysql2 runs these before the connection is first used. If the database
 * refuses one (for example MariaDB, which has no max_execution_time), a
 * warning is logged and the client-side timeout still applies.
 */
export function limitServerQueryTime(pool, timeoutMs) {
  const statements = [
    ["SET SESSION max_execution_time = ?", timeoutMs],
    ["SET SESSION innodb_lock_wait_timeout = ?", Math.max(1, Math.ceil(timeoutMs / 1000))],
  ];

  pool.on("connection", (connection) => {
    for (const [sql, value] of statements) {
      connection.query(sql, [value], (err) => {
        if (err) {
          logger.warn(
            `[Database] "${sql}" was refused on a new connection; the client-side query timeout still applies.`,
            err,
          );
        }
      });
    }
  });
}

// mysql2's client-side timeout, MySQL's max_execution_time (3024) and
// innodb_lock_wait_timeout (1205).
const TIMEOUT_CODES = new Set(["PROTOCOL_SEQUENCE_TIMEOUT", "ER_QUERY_TIMEOUT", "ER_LOCK_WAIT_TIMEOUT"]);
const TIMEOUT_ERRNOS = new Set([3024, 1205]);

// mysql2 gives this error no code, only this message.
const QUEUE_FULL_MESSAGE = "Queue limit reached.";

/** True if a query failed because it ran out of time (Drizzle wraps driver errors as `cause`). */
export function isQueryTimeout(err) {
  return driverErrors(err).some(
    (error) => TIMEOUT_CODES.has(error.code) || TIMEOUT_ERRNOS.has(error.errno),
  );
}

/** True if a query failed because every connection was busy and the waiting queue was full. */
export function isPoolQueueFull(err) {
  return driverErrors(err).some((error) => error.message === QUEUE_FULL_MESSAGE);
}

function driverErrors(err) {
  return [err, err?.cause].filter((error) => error && typeof error === "object");
}
