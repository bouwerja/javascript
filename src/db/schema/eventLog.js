import { mysqlTable, int, varchar, json, timestamp, index } from "drizzle-orm/mysql-core";

/**
 * Audit trail. BaseModel writes one row here, in the same transaction, for
 * every insert, update and delete it performs.
 *
 * Who made the change comes from the audit context (src/utils/auditContext.js),
 * so no model method needs a user argument:
 *   user_id     the signed-in user; JOBS_USER_ID (0) for scheduled jobs;
 *               NULL when no user is known (a static API token, a script)
 *   action      the controller function ("users.create") or the job
 *               ("job:delete-expired-refresh-tokens") that made the change
 *   request_id  the request's X-Request-Id, the same id as its line in the
 *               controller log (LOG_DIR/controller-YYYY-MM-DD.log); NULL for jobs
 */
export const eventLog = mysqlTable(
  "event_log",
  {
    eventId: int("id").autoincrement().primaryKey(),
    eventDate: timestamp("event_date").defaultNow(),
    codeSchema: varchar("code_schema", { length: 255 }).notNull(),
    tableName: varchar("table_name", { length: 255 }).notNull(),
    operationType: varchar("operation_type", { length: 255 }).notNull(),
    primaryKeyId: int("primary_key_id").notNull(),
    changeData: json("change_data"),
    userId: int("user_id"),
    action: varchar("action", { length: 255 }),
    requestId: varchar("request_id", { length: 36 }),
  },
  (table) => [
    // "What did user 7 change on 21 December?"
    index("event_log_user_id_event_date_idx").on(table.userId, table.eventDate),
    // "What did request <id> change?"
    index("event_log_request_id_idx").on(table.requestId),
  ],
);
