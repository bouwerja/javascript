/**
 * MODEL TEST: tests a real model with in-memory storage (no database).
 *
 * The real UserModel code runs (normalisation, validation, toRecord).
 * Only BaseModel's storage is swapped for memory, and it enforces the
 * rules from the Drizzle schema (NOT NULL, lengths, UNIQUE, defaults).
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { UserModel } from "../../../src/models/userModel.js";
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../../../src/errors.js";
import { ROLES } from "../../../src/constants/roles.js";
import { createInMemoryModel, buildUser, TEST_PASSWORD } from "../../helpers/index.js";

describe("UserModel", () => {
  describe("create", () => {
    test("normalises name and email, and applies schema defaults", async () => {
      const { model } = createInMemoryModel(UserModel);

      const user = await model.create({ name: "  Alex  ", email: "  ALEX@Example.com " });

      assert.equal(user.name, "Alex");
      assert.equal(user.email, "alex@example.com");
      assert.equal(user.roleId, ROLES.USER);
      assert.ok(Number.isInteger(user.id));
      assert.ok(user.createdAt instanceof Date);
    });

    test("writes one INSERT entry to the audit log", async () => {
      const { model, auditLog } = createInMemoryModel(UserModel);

      const user = await model.create(buildUser());

      assert.equal(auditLog.length, 1);
      assert.equal(auditLog[0].operationType, "INSERT");
      assert.equal(auditLog[0].tableName, "users");
      assert.equal(auditLog[0].primaryKeyId, user.id);
    });

    test("rejects a duplicate email with the model's conflict message", async () => {
      const { model } = createInMemoryModel(UserModel);
      await model.create(buildUser({ email: "dup@example.com" }));

      await assert.rejects(model.create(buildUser({ email: "DUP@example.com" })), {
        name: ConflictError.name,
        message: "A user with this email already exists",
      });
    });

    test("stores the role it is given", async () => {
      const { model } = createInMemoryModel(UserModel);

      const user = await model.create(buildUser({ roleId: ROLES.ADMIN }));

      assert.equal(user.roleId, ROLES.ADMIN);
    });

    test("rejects an unknown role id and stores nothing", async () => {
      const { model, rows } = createInMemoryModel(UserModel);

      await assert.rejects(model.create(buildUser({ roleId: 99 })), ValidationError);
      assert.equal(rows().length, 0);
    });
  });

  describe("findById", () => {
    test("returns the user", async () => {
      const { model } = createInMemoryModel(UserModel);
      const user = await model.create(buildUser({ name: "Alex" }));

      const found = await model.findById(user.id);

      assert.equal(found.name, "Alex");
    });

    test("throws NotFoundError when the user does not exist", async () => {
      const { model } = createInMemoryModel(UserModel);

      await assert.rejects(model.findById(999), {
        name: NotFoundError.name,
        message: "User not found",
      });
    });
  });

  describe("update", () => {
    test("changes only the given fields and audits the change", async () => {
      const { model, auditLog } = createInMemoryModel(UserModel);
      const user = await model.create(buildUser({ name: "Before" }));

      const updated = await model.update(user.id, { name: "After" });

      assert.equal(updated.name, "After");
      assert.equal(updated.email, user.email);
      assert.equal(auditLog.at(-1).operationType, "UPDATE");
    });

    test("throws NotFoundError for a missing user", async () => {
      const { model } = createInMemoryModel(UserModel);

      await assert.rejects(model.update(999, { name: "Nobody" }), NotFoundError);
    });

    test("rejects an update with no fields", async () => {
      const { model } = createInMemoryModel(UserModel);
      const user = await model.create(buildUser());

      await assert.rejects(model.update(user.id, {}), ValidationError);
    });
  });

  describe("delete", () => {
    test("removes the user and audits the deletion", async () => {
      const { model, rows, auditLog } = createInMemoryModel(UserModel);
      const user = await model.create(buildUser());

      await model.delete(user.id);

      assert.equal(rows().length, 0);
      assert.equal(auditLog.at(-1).operationType, "DELETE");
    });

    test("throws NotFoundError for a user that does not exist", async () => {
      const { model, auditLog } = createInMemoryModel(UserModel);

      await assert.rejects(model.delete(999), NotFoundError);
      assert.equal(auditLog.length, 0);
    });
  });

  describe("passwords", () => {
    test("stores a hash, never the password, and keeps the hash out of records and the audit log", async () => {
      const { model, rows, auditLog } = createInMemoryModel(UserModel);

      const user = await model.create(buildUser({ password: TEST_PASSWORD }));

      assert.match(rows()[0].passwordHash, /^scrypt\$/);
      assert.ok(!JSON.stringify(rows()).includes(TEST_PASSWORD));
      assert.equal("passwordHash" in user, false);
      assert.equal(auditLog[0].changeData.passwordHash, "[REDACTED]");
    });

    test("rejects a password that breaks the length rules", async () => {
      const { model } = createInMemoryModel(UserModel);

      await assert.rejects(model.create(buildUser({ password: "short" })), ValidationError);
    });
  });

  describe("verifyCredentials", () => {
    async function withUser() {
      const store = createInMemoryModel(UserModel);
      await store.model.create(buildUser({ email: "alex@example.com", password: TEST_PASSWORD }));
      return store;
    }

    test("returns the user for the right email and password, ignoring email case", async () => {
      const { model } = await withUser();

      const user = await model.verifyCredentials("ALEX@example.com", TEST_PASSWORD);

      assert.equal(user.email, "alex@example.com");
      assert.equal("passwordHash" in user, false);
    });

    test("gives the same error for a wrong password, an unknown email and no password", async () => {
      const { model } = await withUser();
      await model.create(buildUser({ email: "nopassword@example.com" }));
      const expected = { name: UnauthorizedError.name, message: "Invalid email or password" };

      await assert.rejects(model.verifyCredentials("alex@example.com", "wrong-password-123"), expected);
      await assert.rejects(model.verifyCredentials("nobody@example.com", TEST_PASSWORD), expected);
      await assert.rejects(model.verifyCredentials("nopassword@example.com", TEST_PASSWORD), expected);
    });
  });

  describe("changePassword", () => {
    test("replaces the password after checking the current one", async () => {
      const { model } = createInMemoryModel(UserModel);
      const user = await model.create(buildUser({ password: TEST_PASSWORD }));

      await model.changePassword(user.id, TEST_PASSWORD, "a-brand-new-password-42");

      await assert.rejects(model.verifyCredentials(user.email, TEST_PASSWORD), UnauthorizedError);
      assert.equal((await model.verifyCredentials(user.email, "a-brand-new-password-42")).id, user.id);
    });

    test("rejects a wrong current password", async () => {
      const { model } = createInMemoryModel(UserModel);
      const user = await model.create(buildUser({ password: TEST_PASSWORD }));

      await assert.rejects(
        model.changePassword(user.id, "not-the-password", "a-brand-new-password-42"),
        { name: ValidationError.name, message: "Current password is incorrect" },
      );
    });

    test("throws NotFoundError for a user that does not exist", async () => {
      const { model } = createInMemoryModel(UserModel);

      await assert.rejects(
        model.changePassword(999, TEST_PASSWORD, "a-brand-new-password-42"),
        NotFoundError,
      );
    });
  });
});
