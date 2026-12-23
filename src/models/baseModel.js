import { and, eq, getTableColumns, getTableName, inArray, isNull } from "drizzle-orm";
import { eventLog } from "../db/schema/eventLog.js";
import { isPoolQueueFull, isQueryTimeout } from "../db/limits.js";
import { getAuditContext } from "../utils/auditContext.js";
import {
  AbstractClassError,
  AppError,
  ConflictError,
  DatabaseBusyError,
  DatabaseError,
  DatabaseTimeoutError,
  InvalidArgumentError,
  MissingDependencyError,
  NotFoundError,
} from "../errors.js";

/**
 * Base class for every table-backed model.
 *
 * Subclasses pass their Drizzle table and resource name to the constructor,
 * and override `toRecord(row)` to choose which fields leave the model:
 *
 *   constructor(db, table = invoices) {
 *     super(db, table, { resourceName: "Invoice" });
 *   }
 *
 * Storage methods (none of them returns null):
 *   findById(id, table?)                         -> the record
 *   findAll()                                    -> the records (an empty array if there are none)
 *   findOneBy({ field: value }, table?)          -> the first matching record
 *   findAllBy({ field: value }, table?)          -> the matching records (possibly an empty array)
 *   findRowsBy({ field: value }, table?)         -> the matching raw rows, for use inside models
 *   insertRecord(payload, table?, options?)      -> the inserted record
 *   updateRecord(id, payload, table?, options?)  -> the updated record
 *   updateRecordIf(id, criteria, payload, table?) -> true if the row still matched
 *                                                   criteria and was updated, else false
 *   updateRecordsBy(criteria, payload, table?)   -> the number of rows updated
 *   deleteRecord(id, table?)                     -> nothing
 *   deleteRecords(ids, table?)                   -> the number of rows deleted
 *
 * Errors they throw:
 *   NotFoundError          the record does not exist ("<resourceName> not found")
 *   ConflictError          a duplicate key; pass { conflictMessage } to set its message
 *   DatabaseTimeoutError   the query ran longer than DB_QUERY_TIMEOUT_SECONDS (503)
 *   DatabaseBusyError      every connection was busy and the queue was full (503)
 *   DatabaseError          any other database failure
 *
 * Every insert, update and delete is written to the event_log table in the
 * same transaction, so a failed change leaves no audit row behind. Each audit
 * row also records who made the change (user_id), the controller function or
 * job that made it (action) and the request id, read from the audit context
 * (src/utils/auditContext.js) that BaseController and runJob() set up, so
 * no method here takes a user argument. Fields
 * named in `sensitiveFields` (for example password hashes) are written to the
 * audit log as "[REDACTED]", so the log records that they changed but not
 * their values:
 *
 *   super(db, table, { resourceName: "User", sensitiveFields: ["passwordHash"] });
 *
 * In findOneBy, findAllBy and findRowsBy, each field must be a column of the
 * table; a value of null matches NULL.
 *
 * `table` defaults to the model's own table. Pass another table to write to a
 * related table with the same auditing; such rows are returned unshaped, and
 * a missing one is reported as "Record not found". Tables are expected to have
 * an `id` primary key.
 *
 * For custom queries, wrap the query in `this.runQuery(() => ...)` so that
 * database failures become ConflictError or DatabaseError too.
 */
export class BaseModel {
  constructor(db, table, { resourceName = "Record", sensitiveFields = [] } = {}) {
    if (new.target === BaseModel) {
      throw new AbstractClassError("BaseModel");
    }
    if (!db) {
      throw new MissingDependencyError("db", new.target.name);
    }
    if (!table) {
      throw new MissingDependencyError("table", new.target.name);
    }
    this.db = db;
    this.table = table;
    this.resourceName = resourceName;
    this.sensitiveFields = Object.freeze([...sensitiveFields]);
  }

  toRecord(row) {
    return { ...row };
  }

  async findById(id, targetTable = this.table) {
    const [row] = await this.runQuery(() =>
      this.db.select().from(targetTable).where(eq(targetTable.id, id)),
    );

    if (!row) {
      throw new NotFoundError(this.#resourceNameFor(targetTable));
    }

    return targetTable === this.table ? this.toRecord(row) : { ...row };
  }

  async findAll() {
    const rows = await this.runQuery(() => this.db.select().from(this.table));

    return rows.map((row) => this.toRecord(row));
  }

  async findOneBy(criteria, targetTable = this.table) {
    const [row] = await this.findRowsBy(criteria, targetTable);

    if (!row) {
      throw new NotFoundError(this.#resourceNameFor(targetTable));
    }

    return targetTable === this.table ? this.toRecord(row) : { ...row };
  }

  async findAllBy(criteria, targetTable = this.table) {
    const rows = await this.findRowsBy(criteria, targetTable);

    return rows.map((row) => (targetTable === this.table ? this.toRecord(row) : { ...row }));
  }

  /**
   * The raw rows matching every field in `criteria`, without toRecord().
   * For use inside models only, for example to read a password hash that
   * toRecord() leaves out. Never return raw rows to callers.
   */
  async findRowsBy(criteria, targetTable = this.table) {
    const conditions = this.#conditionsFor(criteria, targetTable);

    return this.runQuery(() =>
      this.db
        .select()
        .from(targetTable)
        .where(and(...conditions)),
    );
  }

  async insertRecord(
    payload,
    targetTable = this.table,
    { conflictMessage = "Record already exists" } = {},
  ) {
    if (!payload || typeof payload !== "object") {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] insertRecord requires a payload object.`,
      );
    }

    const id = await this.runQuery(
      () =>
        this.db.transaction(async (tx) => {
          const [{ id: newId }] = await tx.insert(targetTable).values(payload).$returningId();

          await this.#audit(tx, "INSERT", newId, targetTable, payload);

          return newId;
        }),
      { conflictMessage },
    );

    return this.findById(id, targetTable);
  }

  async updateRecord(
    id,
    payload,
    targetTable = this.table,
    { conflictMessage = "Record already exists" } = {},
  ) {
    if (!id || !payload || typeof payload !== "object") {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] updateRecord requires an id and a payload object.`,
      );
    }

    await this.runQuery(
      () =>
        this.db.transaction(async (tx) => {
          const [result] = await tx.update(targetTable).set(payload).where(eq(targetTable.id, id));

          if (result.affectedRows === 0) {
            throw new NotFoundError(this.#resourceNameFor(targetTable));
          }

          await this.#audit(tx, "UPDATE", id, targetTable, payload);
        }),
      { conflictMessage },
    );

    return this.findById(id, targetTable);
  }

  /**
   * Updates the row only if it still matches `criteria`, in one statement:
   *
   *   UPDATE ... SET ... WHERE id = ? AND used_at IS NULL
   *
   * The database checks and changes the row in one step, so when two requests
   * try at the same moment, exactly one succeeds. Use it to claim something
   * once (a single-use token, a job, a payment):
   *
   *   const claimed = await this.updateRecordIf(id, { usedAt: null }, { usedAt: new Date() });
   *
   * Returns true if the row was updated (and audited), false if no row with
   * this id matches the criteria any more (nothing is changed or audited).
   * In `criteria`, each field must be a column of the table; null matches NULL.
   */
  async updateRecordIf(id, criteria, payload, targetTable = this.table) {
    if (!id || !payload || typeof payload !== "object") {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] updateRecordIf requires an id, criteria and a payload object.`,
      );
    }
    const conditions = this.#conditionsFor(criteria, targetTable, "updateRecordIf");

    return this.runQuery(() =>
      this.db.transaction(async (tx) => {
        const [result] = await tx
          .update(targetTable)
          .set(payload)
          .where(and(eq(targetTable.id, id), ...conditions));

        if (result.affectedRows === 0) return false;

        await this.#audit(tx, "UPDATE", id, targetTable, payload);
        return true;
      }),
    );
  }

  /**
   * Updates every row matching `criteria` with one UPDATE statement, in one
   * transaction with one audit row per updated row, so either all of them
   * change or none do. Returns the number of rows updated (0 if none match).
   *
   *   await this.updateRecordsBy({ userId: 7, revokedAt: null }, { revokedAt: new Date() });
   *
   * The matching rows are locked first, so the audit log lists exactly the
   * rows this call changed. Meant for small sets (a user's sessions, an
   * invoice's lines); for thousands of rows, work in batches.
   */
  async updateRecordsBy(criteria, payload, targetTable = this.table) {
    if (!payload || typeof payload !== "object" || Object.keys(payload).length === 0) {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] updateRecordsBy requires criteria and a payload object.`,
      );
    }
    const conditions = this.#conditionsFor(criteria, targetTable, "updateRecordsBy");

    return this.runQuery(() =>
      this.db.transaction(async (tx) => {
        const found = await tx
          .select({ id: targetTable.id })
          .from(targetTable)
          .where(and(...conditions))
          .for("update");

        if (found.length === 0) return 0;

        const ids = found.map((row) => row.id);
        await tx.update(targetTable).set(payload).where(inArray(targetTable.id, ids));
        await tx
          .insert(eventLog)
          .values(ids.map((id) => this.#auditRow("UPDATE", id, targetTable, payload)));

        return ids.length;
      }),
    );
  }

  async deleteRecord(id, targetTable = this.table) {
    if (!id) {
      throw new InvalidArgumentError(`[${this.constructor.name}] deleteRecord requires an id.`);
    }

    await this.runQuery(() =>
      this.db.transaction(async (tx) => {
        const [result] = await tx.delete(targetTable).where(eq(targetTable.id, id));

        if (result.affectedRows === 0) {
          throw new NotFoundError(this.#resourceNameFor(targetTable));
        }

        await this.#audit(tx, "DELETE", id, targetTable);
      }),
    );
  }

  /**
   * Deletes the rows with these ids in one transaction, with one audit row per
   * deleted row. Ids that do not exist are skipped, so the result can be lower
   * than `ids.length`. Pass ids in batches (at most a few thousand at a time),
   * so that each transaction stays short.
   */
  async deleteRecords(ids, targetTable = this.table) {
    if (!Array.isArray(ids) || ids.some((id) => !id)) {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] deleteRecords requires an array of ids.`,
      );
    }
    if (ids.length === 0) return 0;

    return this.runQuery(() =>
      this.db.transaction(async (tx) => {
        // Locks the rows, so the audit log lists exactly the rows this call deleted.
        const found = await tx
          .select({ id: targetTable.id })
          .from(targetTable)
          .where(inArray(targetTable.id, ids))
          .for("update");

        if (found.length === 0) return 0;

        const foundIds = found.map((row) => row.id);
        await tx.delete(targetTable).where(inArray(targetTable.id, foundIds));
        await tx
          .insert(eventLog)
          .values(foundIds.map((id) => this.#auditRow("DELETE", id, targetTable)));

        return foundIds.length;
      }),
    );
  }

  /**
   * Runs a query and converts database failures into application errors:
   * a duplicate key becomes a ConflictError, a timeout a DatabaseTimeoutError,
   * a full connection queue a DatabaseBusyError, anything else a DatabaseError.
   * AppErrors thrown inside the query (such as NotFoundError) pass through.
   */
  async runQuery(operation, { conflictMessage = "Record already exists" } = {}) {
    try {
      return await operation();
    } catch (err) {
      throw toAppError(err, conflictMessage);
    }
  }

  /** A copy of `details` with every sensitive field replaced by "[REDACTED]". */
  redactForAudit(details) {
    if (!details || typeof details !== "object") return details;

    return Object.fromEntries(
      Object.entries(details).map(([field, value]) => [
        field,
        this.sensitiveFields.includes(field) ? "[REDACTED]" : value,
      ]),
    );
  }

  #resourceNameFor(targetTable) {
    return targetTable === this.table ? this.resourceName : "Record";
  }

  #conditionsFor(criteria, targetTable, method = "findRowsBy") {
    const entries = Object.entries(criteria ?? {});
    if (entries.length === 0) {
      throw new InvalidArgumentError(
        `[${this.constructor.name}] ${method} requires at least one field to match.`,
      );
    }

    const columns = getTableColumns(targetTable);
    return entries.map(([field, value]) => {
      const column = columns[field];
      if (!column) {
        throw new InvalidArgumentError(
          `[${this.constructor.name}] "${field}" is not a column of ${getTableName(targetTable)}.`,
        );
      }
      return value === null ? isNull(column) : eq(column, value);
    });
  }

  async #audit(tx, operationType, recordId, targetTable, details) {
    await tx.insert(eventLog).values(this.#auditRow(operationType, recordId, targetTable, details));
  }

  // `details` is left out for deletes, so change_data is stored as NULL.
  // userId, action and requestId come from the audit context.
  #auditRow(operationType, recordId, targetTable, details) {
    const { userId, action, requestId } = getAuditContext();
    return {
      operationType,
      codeSchema: this.constructor.name,
      tableName: getTableName(targetTable),
      primaryKeyId: Number(recordId),
      changeData: this.redactForAudit(details),
      userId,
      action,
      requestId,
    };
  }
}

/* ---------- Helpers (module-private) ---------- */

function toAppError(err, conflictMessage) {
  if (err instanceof AppError) return err;

  // Drizzle wraps driver errors, so the MySQL code may be on the cause.
  const code = err?.code ?? err?.cause?.code;

  if (code === "ER_DUP_ENTRY") {
    return new ConflictError(conflictMessage, { cause: err });
  }
  if (isQueryTimeout(err)) {
    return new DatabaseTimeoutError(undefined, { cause: err });
  }
  if (isPoolQueueFull(err)) {
    return new DatabaseBusyError(undefined, { cause: err });
  }
  return new DatabaseError(err?.message || "Database operation failed", { code, cause: err });
}
