import mysql from "mysql2/promise";
import { logger } from "../utils/logger.js";

/**
 * A stand-in for a mysql2 connection pool that formats SQL instead of running it.
 *
 * Used when DB_MODE=mock (the default in development), so the app can start
 * and routes can be exercised without a database. Results are placeholders:
 * anything that depends on stored data will not behave as it does against MySQL.
 *
 * Every SELECT, INSERT, UPDATE and DELETE is logged at debug level (printed to
 * the console in development), with its values filled in. The transaction
 * statements Drizzle sends around each write (begin, commit, rollback) are not.
 */
const WRITE_STATEMENT = /^\s*(insert|update|delete)\b/i;

export function createMockPool() {
  const query = async (sqlOrOptions, params) => {
    const isObject = typeof sqlOrOptions === "object" && sqlOrOptions !== null;
    const sql = isObject ? sqlOrOptions.sql : sqlOrOptions;
    // As in mysql2, values may come as the second argument (which Drizzle uses)
    // or inside the options object.
    const values = params ?? (isObject ? sqlOrOptions.values : undefined) ?? [];
    const formattedSql = mysql.format(sql, values);

    // Drizzle sends selects with rowsAsArray, and everything else without it.
    if (isObject && sqlOrOptions.rowsAsArray) {
      logger.debug(`[Database] ${formattedSql}`);
      return [[[formattedSql]], []];
    }

    if (WRITE_STATEMENT.test(sql)) {
      logger.debug(`[Database] ${formattedSql}`);
    }

    return [[{ sql: formattedSql, rawSql: sql, values }], []];
  };

  return {
    query,
    execute: query,
    getConnection: async () => ({
      query,
      execute: query,
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
    }),
    end: async () => {},
  };
}
