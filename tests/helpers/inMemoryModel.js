import { getTableColumns, getTableName, is, SQL } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/mysql-core";
import {
  ConflictError,
  DatabaseError,
  InvalidArgumentError,
  NotFoundError,
  UnsupportedOperationError,
} from "../../src/errors.js";
import { getAuditContext } from "../../src/utils/auditContext.js";

/**
 * Creates a REAL model instance whose BaseModel storage methods (findById,
 * findAll, findRowsBy, insertRecord, updateRecord, updateRecordIf,
 * updateRecordsBy, deleteRecord, deleteRecords) use in-memory tables.
 * findOneBy and findAllBy are built on findRowsBy, so they work too.
 *
 * - The model's own code (normalisation, validation, toRecord) runs unchanged.
 * - The storage methods take the same arguments, return the same values and
 *   throw the same errors as BaseModel's: NotFoundError for a missing record,
 *   ConflictError for a duplicate key, DatabaseError for other schema violations.
 * - Table rules are read from the Drizzle schema: auto-increment, defaults,
 *   NOT NULL, varchar length, UNIQUE columns and unique indexes.
 * - The audit log hides the model's sensitiveFields, as BaseModel does, and
 *   records userId, action and requestId from the audit context, so tests can
 *   check who a change is recorded against.
 * - Custom queries that use `this.db` directly are NOT emulated: they throw
 *   UnsupportedOperationError. Stub them with t.mock.method(...) or cover them
 *   in integration tests.
 *
 * Works for any class that extends BaseModel. No per-model fake is needed.
 *
 *   const { model, auditLog, rows, seed } = createInMemoryModel(UserModel);
 */
export function createInMemoryModel(ModelClass, ...extraConstructorArgs) {
  const model = new ModelClass(createGuardDb(ModelClass.name), ...extraConstructorArgs);
  const tables = new Map(); // Drizzle table -> in-memory table
  const auditLog = [];

  const tableFor = (drizzleTable = model.table) => {
    if (!tables.has(drizzleTable)) {
      tables.set(drizzleTable, createInMemoryTable(drizzleTable));
    }
    return tables.get(drizzleTable);
  };
  tableFor(model.table);

  // Mirrors BaseModel: a missing row of the model's own table is reported with
  // the model's resource name, a missing row of another table as "Record".
  const resourceNameFor = (drizzleTable) =>
    drizzleTable === model.table ? model.resourceName : "Record";

  // Mirrors BaseModel: rows of the model's own table go through toRecord(),
  // rows of other tables are returned as plain copies.
  const present = (row, drizzleTable) => {
    const copy = structuredClone(row);
    return drizzleTable === model.table ? model.toRecord(copy) : copy;
  };

  const audit = (operationType, primaryKeyId, drizzleTable, changeData) => {
    auditLog.push({
      operationType,
      dbSchema: model.constructor.name,
      tableName: getTableName(drizzleTable),
      primaryKeyId: Number(primaryKeyId),
      changeData:
        changeData === undefined ? undefined : structuredClone(model.redactForAudit(changeData)),
      ...getAuditContext(),
    });
  };

  // Own properties on this one instance override BaseModel's prototype methods.
  // The model source files are never modified.
  Object.assign(model, {
    async findById(id, targetTable = model.table) {
      const row = tableFor(targetTable).get(id, resourceNameFor(targetTable));
      return present(row, targetTable);
    },

    async findAll() {
      return tableFor(model.table)
        .all()
        .map((row) => present(row, model.table));
    },

    async findRowsBy(criteria, targetTable = model.table) {
      return tableFor(targetTable)
        .findBy(criteria, model.constructor.name)
        .map((row) => structuredClone(row));
    },

    async insertRecord(
      payload,
      targetTable = model.table,
      { conflictMessage = "Record already exists" } = {},
    ) {
      if (!payload || typeof payload !== "object") {
        throw new InvalidArgumentError(
          `[${model.constructor.name}] insertRecord requires a payload object.`,
        );
      }
      const table = tableFor(targetTable);
      const row = table.insert(payload, conflictMessage);
      audit("INSERT", row[table.primaryKey], targetTable, payload);
      return present(row, targetTable);
    },

    async updateRecord(
      id,
      payload,
      targetTable = model.table,
      { conflictMessage = "Record already exists" } = {},
    ) {
      if (!id || !payload || typeof payload !== "object") {
        throw new InvalidArgumentError(
          `[${model.constructor.name}] updateRecord requires an id and a payload object.`,
        );
      }
      const row = tableFor(targetTable).update(
        id,
        payload,
        conflictMessage,
        resourceNameFor(targetTable),
      );
      audit("UPDATE", id, targetTable, payload);
      return present(row, targetTable);
    },

    // Like the database, checks the criteria and updates the row in one step,
    // so of two calls at the same moment exactly one returns true.
    async updateRecordIf(id, criteria, payload, targetTable = model.table) {
      if (!id || !payload || typeof payload !== "object") {
        throw new InvalidArgumentError(
          `[${model.constructor.name}] updateRecordIf requires an id, criteria and a payload object.`,
        );
      }
      const table = tableFor(targetTable);
      const matches = table
        .findBy(criteria, model.constructor.name, "updateRecordIf")
        .some((row) => Number(row[table.primaryKey]) === Number(id));
      if (!matches) return false;

      table.update(id, payload, "Record already exists", resourceNameFor(targetTable));
      audit("UPDATE", id, targetTable, payload);
      return true;
    },

    async updateRecordsBy(criteria, payload, targetTable = model.table) {
      if (!payload || typeof payload !== "object" || Object.keys(payload).length === 0) {
        throw new InvalidArgumentError(
          `[${model.constructor.name}] updateRecordsBy requires criteria and a payload object.`,
        );
      }
      const table = tableFor(targetTable);
      const ids = table
        .findBy(criteria, model.constructor.name, "updateRecordsBy")
        .map((row) => row[table.primaryKey]);
      for (const id of ids) {
        table.update(id, payload, "Record already exists", resourceNameFor(targetTable));
        audit("UPDATE", id, targetTable, payload);
      }
      return ids.length;
    },

    async deleteRecord(id, targetTable = model.table) {
      if (!id) {
        throw new InvalidArgumentError(`[${model.constructor.name}] deleteRecord requires an id.`);
      }
      tableFor(targetTable).delete(id, resourceNameFor(targetTable));
      audit("DELETE", id, targetTable);
    },

    async deleteRecords(ids, targetTable = model.table) {
      if (!Array.isArray(ids) || ids.some((id) => !id)) {
        throw new InvalidArgumentError(
          `[${model.constructor.name}] deleteRecords requires an array of ids.`,
        );
      }
      const table = tableFor(targetTable);
      const existing = [...new Set(ids.map(Number))].filter((id) => table.has(id));
      for (const id of existing) {
        table.delete(id);
        audit("DELETE", id, targetTable);
      }
      return existing.length;
    },
  });

  return {
    model,
    auditLog,
    /** Raw stored rows (column keys as in the schema), for assertions. */
    rows: (drizzleTable = model.table) =>
      tableFor(drizzleTable)
        .all()
        .map((row) => structuredClone(row)),
    /** Inserts rows directly, without auditing, to set up a test. */
    seed: (rows, drizzleTable = model.table) => {
      const table = tableFor(drizzleTable);
      rows.forEach((row) => table.insert(row));
    },
  };
}

/* ------------------------------------------------------------------ */

/** A stand-in for `db` that fails loudly and clearly if a custom query uses it. */
function createGuardDb(modelName) {
  return new Proxy(
    {},
    {
      get(_, prop) {
        // Allow inspection (console.log, await checks) without throwing.
        if (typeof prop === "symbol" || prop === "then") return undefined;
        throw new UnsupportedOperationError(
          `[inMemoryModel] ${modelName} used this.db.${prop}, a custom query that is not emulated in memory. ` +
            "Stub that method in this test with t.mock.method(...), or test it in an integration test.",
        );
      },
    },
  );
}

/** An in-memory table that enforces the rules declared in a Drizzle MySQL schema. */
function createInMemoryTable(drizzleTable) {
  const columns = Object.entries(getTableColumns(drizzleTable)); // [jsKey, Column]
  const keyForDbName = new Map(columns.map(([key, col]) => [col.name, key]));

  const primary = columns.find(([, col]) => col.primary);
  if (!primary) {
    throw new InvalidArgumentError(
      `[inMemoryModel] table "${getTableName(drizzleTable)}" has no primary key.`,
    );
  }
  const [primaryKey, primaryColumn] = primary;

  const config = getTableConfig(drizzleTable);
  const uniqueKeySets = [
    ...columns.filter(([, col]) => col.isUnique).map(([key]) => [key]),
    ...config.indexes
      .filter((index) => index.config.unique)
      .map((index) => index.config.columns.map((col) => keyForDbName.get(col.name))),
    ...config.uniqueConstraints.map((u) => u.columns.map((col) => keyForDbName.get(col.name))),
  ];

  const rows = new Map();
  let nextId = 1;

  // Primary keys are expected to be auto-increment integers.
  const normaliseId = (id) => Number(id);

  function withDefaults(payload) {
    const row = {};
    for (const [key, col] of columns) {
      let value = payload[key];
      if (value === undefined) {
        if (key === primaryKey && primaryColumn.autoIncrement) value = nextId;
        else if (typeof col.defaultFn === "function") value = col.defaultFn();
        else if (col.hasDefault && is(col.default, SQL)) value = sqlDefault(col);
        else if (col.hasDefault) value = structuredClone(col.default);
      }
      // A column with no value is stored as NULL, as MySQL does.
      row[key] = value ?? null;
    }
    return row;
  }

  function validate(row, conflictMessage, ignoreId) {
    for (const [key, col] of columns) {
      const value = row[key];
      if (col.notNull && value == null) {
        throw databaseError("ER_BAD_NULL_ERROR", `Column '${col.name}' cannot be null`);
      }
      if (col.length && typeof value === "string" && value.length > col.length) {
        throw databaseError("ER_DATA_TOO_LONG", `Data too long for column '${col.name}'`);
      }
    }
    for (const keys of uniqueKeySets) {
      if (keys.some((key) => row[key] == null)) continue; // MySQL allows repeated NULLs
      const clash = [...rows.values()].find(
        (other) =>
          other[primaryKey] !== ignoreId && keys.every((key) => sameValue(other[key], row[key])),
      );
      if (clash) {
        throw new ConflictError(conflictMessage ?? "Record already exists", {
          cause: databaseError("ER_DUP_ENTRY", `Duplicate entry for ${keys.join(", ")}`),
        });
      }
    }
  }

  function get(id, resourceName = "Record") {
    const row = rows.get(normaliseId(id));
    if (!row) {
      throw new NotFoundError(resourceName);
    }
    return row;
  }

  return {
    primaryKey,

    get,

    has(id) {
      return rows.has(normaliseId(id));
    },

    all() {
      return [...rows.values()];
    },

    findBy(criteria, modelName, method = "findRowsBy") {
      const entries = Object.entries(criteria ?? {});
      if (entries.length === 0) {
        throw new InvalidArgumentError(
          `[${modelName}] ${method} requires at least one field to match.`,
        );
      }
      for (const [field] of entries) {
        if (!columns.some(([key]) => key === field)) {
          throw new InvalidArgumentError(
            `[${modelName}] "${field}" is not a column of ${getTableName(drizzleTable)}.`,
          );
        }
      }
      return [...rows.values()].filter((row) =>
        entries.every(([field, value]) =>
          value === null ? row[field] == null : sameValue(row[field], value),
        ),
      );
    },

    insert(payload, conflictMessage) {
      const row = withDefaults(payload);
      validate(row, conflictMessage);
      rows.set(row[primaryKey], structuredClone(row));
      nextId = Math.max(nextId, row[primaryKey] + 1);
      return row;
    },

    update(id, payload, conflictMessage, resourceName) {
      const existing = get(id, resourceName);
      const changes = Object.fromEntries(
        Object.entries(payload).filter(([key]) => columns.some(([k]) => k === key)),
      );
      const updated = { ...existing, ...changes };
      validate(updated, conflictMessage, existing[primaryKey]);
      rows.set(existing[primaryKey], structuredClone(updated));
      return updated;
    },

    delete(id, resourceName = "Record") {
      if (!rows.delete(normaliseId(id))) {
        throw new NotFoundError(resourceName);
      }
    },
  };
}

function sqlDefault(col) {
  if (col.columnType === "MySqlTimestamp" || col.columnType === "MySqlDateTime") {
    return new Date(); // defaultNow()
  }
  throw new UnsupportedOperationError(
    `[inMemoryModel] column '${col.name}' has a SQL default that is not emulated. Extend sqlDefault() for it.`,
  );
}

// Approximates MySQL's default utf8mb4_0900_ai_ci collation:
// case- and accent-insensitive comparison for strings.
function sameValue(a, b) {
  if (typeof a === "string" && typeof b === "string") {
    return a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

/** The same error BaseModel raises when MySQL rejects a value. */
function databaseError(code, message) {
  return new DatabaseError(message, { code });
}
