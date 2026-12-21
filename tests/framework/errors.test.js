/**
 * FRAMEWORK TEST: the error classes in src/errors.js, and that framework code
 * throws them instead of plain Errors.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  AbstractClassError,
  AppError,
  ConfigurationError,
  ConflictError,
  DatabaseBusyError,
  DatabaseError,
  DatabaseTimeoutError,
  ForbiddenError,
  InvalidArgumentError,
  MissingDependencyError,
  NotFoundError,
  ResponseError,
  TooManyRequestsError,
  UnauthorizedError,
  UnsupportedOperationError,
  ValidationError,
} from "../../src/errors.js";
import { BaseModel } from "../../src/models/baseModel.js";
import { UserModel } from "../../src/models/userModel.js";
import { users } from "../../src/db/schema/users.js";
import { createModels } from "../../src/register.js";
import { UserController } from "../../src/controllers/userController.js";
import { createInMemoryModel } from "../helpers/index.js";

describe("error classes", () => {
  const expected = [
    [ValidationError, 400],
    [UnauthorizedError, 401],
    [ForbiddenError, 403],
    [NotFoundError, 404],
    [ConflictError, 409],
    [TooManyRequestsError, 429],
    [ConfigurationError, 500],
    [MissingDependencyError, 500],
    [InvalidArgumentError, 500],
    [AbstractClassError, 500],
    [DatabaseError, 500],
    [DatabaseBusyError, 503],
    [DatabaseTimeoutError, 503],
    [UnsupportedOperationError, 500],
    [ResponseError, 502],
  ];

  for (const [ErrorClass, status] of expected) {
    test(`${ErrorClass.name} is an AppError with status ${status}`, () => {
      const error = new ErrorClass();

      assert.ok(error instanceof AppError);
      assert.equal(error.statusCode, status);
      assert.equal(error.name, ErrorClass.name);
    });
  }

  test("NotFoundError names the missing resource", () => {
    assert.equal(new NotFoundError("User").message, "User not found");
  });

  test("MissingDependencyError names what is missing and where", () => {
    const error = new MissingDependencyError("db", "createModels");

    assert.equal(error.message, "[createModels] db is required.");
    assert.equal(error.dependency, "db");
  });

  test("DatabaseError keeps the database error code and cause", () => {
    const cause = new Error("driver failure");
    const error = new DatabaseError("Query failed", { code: "ER_LOCK_DEADLOCK", cause });

    assert.equal(error.code, "ER_LOCK_DEADLOCK");
    assert.equal(error.cause, cause);
  });
});

describe("framework code throws named errors", () => {
  test("createApp without models throws MissingDependencyError", async () => {
    const { createApp } = await import("../../src/app.js");

    assert.throws(() => createApp(), {
      name: MissingDependencyError.name,
      message: "[createApp] models is required.",
    });
  });

  test("createModels without a database throws MissingDependencyError", () => {
    assert.throws(() => createModels(), MissingDependencyError);
  });

  test("a controller without its model throws MissingDependencyError", () => {
    assert.throws(() => new UserController(), {
      name: MissingDependencyError.name,
      message: "[UserController] userModel is required.",
    });
  });

  test("BaseModel cannot be created directly", () => {
    assert.throws(() => new BaseModel({}, users), AbstractClassError);
  });

  test("a model without a database throws MissingDependencyError", () => {
    assert.throws(() => new UserModel(), {
      name: MissingDependencyError.name,
      message: "[UserModel] db is required.",
    });
  });

  test("storage methods reject invalid arguments with InvalidArgumentError", async () => {
    const { model } = createInMemoryModel(UserModel);

    await assert.rejects(model.insertRecord(undefined), InvalidArgumentError);
    await assert.rejects(model.updateRecord(1, undefined), InvalidArgumentError);
    await assert.rejects(model.deleteRecord(undefined), InvalidArgumentError);
  });

  test("in-memory models report schema violations as DatabaseError", async () => {
    const { model } = createInMemoryModel(UserModel);

    await assert.rejects(model.insertRecord({ name: "No email" }), {
      name: DatabaseError.name,
      code: "ER_BAD_NULL_ERROR",
    });
  });

  test("in-memory models refuse custom queries with UnsupportedOperationError", async () => {
    const { model } = createInMemoryModel(UserModel);

    await assert.rejects(model.search({ searchTerm: "someone" }), UnsupportedOperationError);
  });
});
