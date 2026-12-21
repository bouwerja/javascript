import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { loadDatabaseConfig } from "../config.js";
import { limitServerQueryTime, withQueryTimeout } from "./limits.js";
import { createMockPool } from "./mockPool.js";

/*
 * Register every schema file here (import it and spread it into `schema`)
 * so Drizzle's relational queries know about it.
 */
import * as eventLogSchema from "./schema/eventLog.js";
import * as usersSchema from "./schema/users.js";
import * as refreshTokensSchema from "./schema/refreshTokens.js";

export const schema = {
  ...eventLogSchema,
  ...usersSchema,
  ...refreshTokensSchema,
};

/**
 * Settings from the env file, checked in src/config.js (loadDatabaseConfig):
 *   DB_MODE                    mock: SQL is printed instead of run; no database needed
 *                              (the default when NODE_ENV=development).
 *                              mysql: a real MySQL connection pool (the default elsewhere).
 *   DB_CONNECTION_LIMIT        most connections the pool opens
 *   DB_QUEUE_LIMIT             most requests that may wait for a free connection
 *   DB_QUERY_TIMEOUT_SECONDS   longest a query may run (see ./limits.js)
 */
const settings = loadDatabaseConfig(process.env);

export const DB_MODE = settings.mode;

/** Which database the pool connects to, for the health check (never the user or password). */
export const DB_TARGET = Object.freeze({
  host: settings.host,
  port: settings.port,
  database: settings.database,
});

/** The pool limits in use, for the startup log and the health check. */
export const DB_LIMITS = Object.freeze({
  connectionLimit: settings.connectionLimit,
  queueLimit: settings.queueLimit,
  queryTimeoutMs: settings.queryTimeoutMs,
});

export const pool = DB_MODE === "mock" ? createMockPool() : createMysqlPool(settings);

export const db = drizzle(pool, { schema, mode: "default" });

function createMysqlPool(config) {
  const mysqlPool = mysql.createPool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    connectionLimit: config.connectionLimit,
    queueLimit: config.queueLimit,
    waitForConnections: true,
  });

  limitServerQueryTime(mysqlPool, config.queryTimeoutMs);
  return withQueryTimeout(mysqlPool, config.queryTimeoutMs);
}
