/**
 * FRAMEWORK TEST: the real BaseModel storage methods (not the in-memory
 * version), run against a small fake database that returns the results and
 * failures a MySQL driver would.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { UserModel } from "../../src/models/userModel.js";
import {
  ConflictError,
  DatabaseBusyError,
  DatabaseError,
  DatabaseTimeoutError,
  InvalidArgumentError,
  NotFoundError,
} from "../../src/errors.js";

const USER_ROW = {
  id: 1,
  name: "Alex",
  email: "alex@example.com",
  roleId: 2,
  createdAt: new Date("2026-12-21T08:00:00Z"),
};

/**
 * A fake Drizzle database. Every query builder resolves to the given result,
 * or rejects with `failWith` when it is set.
 *   rows          rows returned by select(), inside or outside a transaction
 *   affectedRows  reported by update() and delete()
 *   failWith      error every query rejects with
 */
function fakeDb({ rows = [], affectedRows = 1, failWith } = {}) {
  const calls = [];
  const inserted = []; // every values(...) payload, in order

  const query = (name, result) => {
    calls.push(name);
    const builder = {
      from: () => builder,
      where: () => builder,
      for: () => builder,
      set: () => builder,
      values: (value) => {
        inserted.push(value);
        return builder;
      },
      $returningId: () => builder,
      then: (onFulfilled, onRejected) =>
        (failWith ? Promise.reject(failWith) : Promise.resolve(result)).then(
          onFulfilled,
          onRejected,
        ),
    };
    return builder;
  };

  const tx = {
    select: () => query("select", rows),
    insert: () => query("insert", [{ id: USER_ROW.id }]),
    update: () => query("update", [{ affectedRows }]),
    delete: () => query("delete", [{ affectedRows }]),
  };

  return {
    calls,
    inserted,
    select: () => query("select", rows),
    transaction: async (callback) => callback(tx),
  };
}

/** A MySQL driver error, wrapped the way Drizzle wraps it. */
function driverError(code) {
  return new Error("Failed query", { cause: Object.assign(new Error(code), { code }) });
}

describe("BaseModel", () => {
  describe("findById", () => {
    test("returns the record, shaped by toRecord()", async () => {
      const model = new UserModel(fakeDb({ rows: [USER_ROW] }));

      const user = await model.findById(1);

      assert.deepEqual(user, USER_ROW);
    });

    test("throws NotFoundError with the model's resource name", async () => {
      const model = new UserModel(fakeDb({ rows: [] }));

      await assert.rejects(model.findById(999), {
        name: NotFoundError.name,
        message: "User not found",
      });
    });
  });

  describe("findAll", () => {
    test("returns an empty array when there are no records", async () => {
      const model = new UserModel(fakeDb({ rows: [] }));

      assert.deepEqual(await model.findAll(), []);
    });
  });

  describe("insertRecord", () => {
    test("inserts, audits and returns the new record", async () => {
      const db = fakeDb({ rows: [USER_ROW] });
      const model = new UserModel(db);

      const user = await model.create({ name: "Alex", email: "alex@example.com" });

      assert.equal(user.id, 1);
      assert.deepEqual(db.calls, ["insert", "insert", "select"]); // record, audit, read back
    });

    test("turns a duplicate key into ConflictError with the model's message", async () => {
      const model = new UserModel(fakeDb({ failWith: driverError("ER_DUP_ENTRY") }));

      await assert.rejects(model.create({ name: "Alex", email: "alex@example.com" }), {
        name: ConflictError.name,
        message: "A user with this email already exists",
      });
    });

    test("turns any other database failure into DatabaseError", async () => {
      const model = new UserModel(fakeDb({ failWith: driverError("ER_LOCK_DEADLOCK") }));

      await assert.rejects(model.create({ name: "Alex", email: "alex@example.com" }), {
        name: DatabaseError.name,
        code: "ER_LOCK_DEADLOCK",
      });
    });
  });

  describe("updateRecord", () => {
    test("throws NotFoundError when no row was changed, without auditing", async () => {
      const db = fakeDb({ affectedRows: 0 });
      const model = new UserModel(db);

      await assert.rejects(model.update(999, { name: "Nobody" }), NotFoundError);
      assert.deepEqual(db.calls, ["update"]);
    });

    test("returns the updated record", async () => {
      const model = new UserModel(fakeDb({ rows: [USER_ROW] }));

      const user = await model.update(1, { name: "Alex" });

      assert.equal(user.name, "Alex");
    });
  });

  describe("deleteRecord", () => {
    test("deletes and audits the record", async () => {
      const db = fakeDb();
      const model = new UserModel(db);

      await model.delete(1);

      assert.deepEqual(db.calls, ["delete", "insert"]); // record, audit
    });

    test("throws NotFoundError when no row was deleted, without auditing", async () => {
      const db = fakeDb({ affectedRows: 0 });
      const model = new UserModel(db);

      await assert.rejects(model.delete(999), {
        name: NotFoundError.name,
        message: "User not found",
      });
      assert.deepEqual(db.calls, ["delete"]);
    });
  });

  describe("time limits and a busy pool", () => {
    const timeouts = [
      ["mysql2's client-side timeout", "PROTOCOL_SEQUENCE_TIMEOUT"],
      ["MySQL's max_execution_time", "ER_QUERY_TIMEOUT"],
      ["MySQL's lock wait timeout", "ER_LOCK_WAIT_TIMEOUT"],
    ];

    for (const [label, code] of timeouts) {
      test(`${label} (${code}) becomes DatabaseTimeoutError (503)`, async () => {
        const model = new UserModel(fakeDb({ failWith: driverError(code) }));

        const error = await model.findById(1).catch((err) => err);

        assert.ok(error instanceof DatabaseTimeoutError);
        assert.equal(error.statusCode, 503);
        assert.equal(error.cause.cause.code, code);
      });
    }

    test("a full connection queue becomes DatabaseBusyError (503)", async () => {
      const queueFull = new Error("Failed query", { cause: new Error("Queue limit reached.") });
      const model = new UserModel(fakeDb({ failWith: queueFull }));

      const error = await model.findAll().catch((err) => err);

      assert.ok(error instanceof DatabaseBusyError);
      assert.equal(error.statusCode, 503);
    });
  });

  describe("deleteRecords", () => {
    test("deletes the rows that exist and writes one audit row for each, in one transaction", async () => {
      const db = fakeDb({ rows: [{ id: 4 }, { id: 9 }] });
      const model = new UserModel(db);

      const deleted = await model.deleteRecords([4, 9, 12]);

      assert.equal(deleted, 2);
      assert.deepEqual(db.calls, ["select", "delete", "insert"]); // lock rows, delete, audit
      assert.deepEqual(
        db.inserted.at(-1).map((row) => [row.operationType, row.tableName, row.primaryKeyId]),
        [
          ["DELETE", "users", 4],
          ["DELETE", "users", 9],
        ],
      );
    });

    test("does nothing for an empty list", async () => {
      const db = fakeDb();
      const model = new UserModel(db);

      assert.equal(await model.deleteRecords([]), 0);
      assert.deepEqual(db.calls, []);
    });

    test("deletes and audits nothing when none of the ids exist", async () => {
      const db = fakeDb({ rows: [] });
      const model = new UserModel(db);

      assert.equal(await model.deleteRecords([12]), 0);
      assert.deepEqual(db.calls, ["select"]);
    });

    test("requires an array of ids", async () => {
      const model = new UserModel(fakeDb());

      await assert.rejects(model.deleteRecords(5), InvalidArgumentError);
      await assert.rejects(model.deleteRecords([5, null]), InvalidArgumentError);
    });

    test("turns a driver failure into a DatabaseError", async () => {
      const model = new UserModel(fakeDb({ failWith: driverError("ER_LOCK_DEADLOCK") }));

      await assert.rejects(model.deleteRecords([4]), {
        name: DatabaseError.name,
        code: "ER_LOCK_DEADLOCK",
      });
    });
  });

  describe("findOneBy and findRowsBy", () => {
    test("findOneBy returns the first match, shaped by toRecord()", async () => {
      const model = new UserModel(fakeDb({ rows: [USER_ROW] }));

      assert.deepEqual(await model.findOneBy({ email: USER_ROW.email }), USER_ROW);
    });

    test("findOneBy throws NotFoundError when nothing matches", async () => {
      const model = new UserModel(fakeDb({ rows: [] }));

      await assert.rejects(model.findOneBy({ email: "nobody@example.com" }), NotFoundError);
    });

    test("findAllBy returns an empty array when nothing matches", async () => {
      const model = new UserModel(fakeDb({ rows: [] }));

      assert.deepEqual(await model.findAllBy({ roleId: 1 }), []);
    });

    test("rejects an unknown field or no fields with InvalidArgumentError", async () => {
      const model = new UserModel(fakeDb());

      await assert.rejects(model.findRowsBy({ nickname: "Al" }), {
        name: InvalidArgumentError.name,
        message: /"nickname" is not a column of users/,
      });
      await assert.rejects(model.findRowsBy({}), InvalidArgumentError);
    });
  });

  describe("audit log", () => {
    test("hides sensitive fields but stores the rest", async () => {
      const db = fakeDb({ rows: [USER_ROW] });
      const model = new UserModel(db);

      await model.create({ name: "Alex", email: "alex@example.com", password: "correct-horse-battery-staple" });
      const [record, audit] = db.inserted;

      assert.match(record.passwordHash, /^scrypt\$/);
      assert.equal(audit.changeData.passwordHash, "[REDACTED]");
      assert.equal(audit.changeData.email, "alex@example.com");
      assert.equal(audit.operationType, "INSERT");
    });
  });

  describe("runQuery", () => {
    test("custom queries get the same error conversion", async () => {
      const model = new UserModel(fakeDb({ failWith: driverError("ER_ACCESS_DENIED_ERROR") }));

      await assert.rejects(model.findByEmail("alex@example.com"), {
        name: DatabaseError.name,
        code: "ER_ACCESS_DENIED_ERROR",
      });
    });

    test("a custom query that finds nothing throws NotFoundError", async () => {
      const model = new UserModel(fakeDb({ rows: [] }));

      await assert.rejects(model.findByEmail("nobody@example.com"), NotFoundError);
    });
  });
});
