/**
 * INTEGRATION TEST: the real app over HTTP (routing, auth, controllers,
 * models and the error handler together), with in-memory storage.
 *
 * A fresh server and fresh data are created for every test.
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { startTestServer, buildUser } from "../../helpers/index.js";
import { ROLES } from "../../../src/constants/roles.js";
import { DatabaseBusyError, DatabaseError, DatabaseTimeoutError } from "../../../src/errors.js";
import { logger } from "../../../src/utils/logger.js";

describe("Users API", () => {
  let api;

  beforeEach(async () => {
    api = await startTestServer();
  });

  afterEach(async () => {
    await api.close();
  });

  describe("authentication", () => {
    test("GET /users without a token responds 401", async () => {
      const res = await api.request("GET", "/users", { auth: false });

      assert.equal(res.status, 401);
      assert.equal(res.body.success, false);
      assert.equal(res.body.code, 401);
    });

    test("GET /users with an unknown token responds 401", async () => {
      const res = await api.request("GET", "/users", {
        auth: false,
        headers: { Authorization: "Bearer not-a-real-token" },
      });

      assert.equal(res.status, 401);
    });
  });

  describe("role checks (src/constants/access.js)", () => {
    test("GET /users is for admins only", async () => {
      const asAdmin = await api.request("GET", "/users", { role: ROLES.ADMIN });
      const asUser = await api.request("GET", "/users", { role: ROLES.USER });
      const asService = await api.request("GET", "/users", { role: ROLES.SERVICE });

      assert.equal(asAdmin.status, 200);
      assert.equal(asUser.status, 403);
      assert.equal(asService.status, 403);
    });

    test("a 403 does not reveal which roles are allowed", async () => {
      const res = await api.request("GET", "/users", { role: ROLES.USER });

      assert.equal(res.body.success, false);
      assert.equal(res.body.code, 403);
      assert.equal(res.body.error.message, "You do not have permission to do this.");
    });

    test("GET /users/:id is allowed for admins and users", async () => {
      const user = await api.models.user.create(buildUser());

      const asUser = await api.request("GET", `/users/${user.id}`, { role: ROLES.USER });
      const asService = await api.request("GET", `/users/${user.id}`, { role: ROLES.SERVICE });

      assert.equal(asUser.status, 200);
      assert.equal(asService.status, 403);
    });

    test("POST /users is allowed for admins and services, not users", async () => {
      const before = api.stores.user.rows().length;

      const asService = await api.request("POST", "/users", {
        role: ROLES.SERVICE,
        body: buildUser(),
      });
      const asUser = await api.request("POST", "/users", { role: ROLES.USER, body: buildUser() });

      assert.equal(asService.status, 201);
      assert.equal(asUser.status, 403);
      assert.equal(api.stores.user.rows().length, before + 1);
    });

    test("the role check runs after authentication: no token is still 401", async () => {
      const res = await api.request("POST", "/users", { auth: false, body: buildUser() });

      assert.equal(res.status, 401);
    });
  });

  describe("POST /users", () => {
    test("creates a user (201) and audits it", async () => {
      const res = await api.request("POST", "/users", {
        body: buildUser({ email: "New.User@Example.com" }),
      });

      assert.equal(res.status, 201);
      assert.equal(res.body.data.email, "new.user@example.com");
      assert.equal(api.stores.user.auditLog.length, 1);
    });

    test("responds 409 for a duplicate email", async () => {
      const body = buildUser({ email: "dup@example.com" });
      await api.request("POST", "/users", { body });

      const res = await api.request("POST", "/users", { body });

      assert.equal(res.status, 409);
      assert.match(res.body.error.message, /already exists/);
    });

    test("responds 400 for malformed JSON", async () => {
      const res = await api.request("POST", "/users", { body: "{bad json" });

      assert.equal(res.status, 400);
    });
  });

  describe("GET /users/:id", () => {
    test("responds 200 with the user", async () => {
      const user = await api.models.user.create(buildUser({ name: "Alex" }));

      const res = await api.request("GET", `/users/${user.id}`);

      assert.equal(res.status, 200);
      assert.equal(res.body.data.name, "Alex");
    });

    test("responds 404 for a missing user", async () => {
      const res = await api.request("GET", "/users/999");

      assert.equal(res.status, 404);
    });
  });

  describe("error handling", () => {
    test("unexpected errors respond 500 without leaking details, and are logged", async (t) => {
      const logError = t.mock.method(logger, "error", () => {});
      t.mock.method(api.models.user, "findAll", async () => {
        throw new DatabaseError("Access denied on table secret_internal_table", {
          code: "ER_TABLEACCESS_DENIED_ERROR",
        });
      });

      const res = await api.request("GET", "/users");

      assert.equal(res.status, 500);
      assert.equal(res.body.error.message, "Internal Server Error");
      assert.doesNotMatch(res.text, /secret_internal_table/);
      assert.equal(logError.mock.callCount(), 1);
      assert.ok(logError.mock.calls[0].arguments[1] instanceof DatabaseError);
    });

    test("a timed-out query responds 503 with a message the client can act on", async (t) => {
      const logError = t.mock.method(logger, "error", () => {});
      t.mock.method(api.models.user, "findAll", async () => {
        throw new DatabaseTimeoutError(undefined, { cause: new Error("Query inactivity timeout") });
      });

      const res = await api.request("GET", "/users");

      assert.equal(res.status, 503);
      assert.equal(res.body.error.message, "The request took too long. Please try again later.");
      assert.doesNotMatch(res.text, /inactivity/);
      assert.equal(logError.mock.callCount(), 1);
    });

    test("a busy database responds 503 asking the client to try again", async (t) => {
      t.mock.method(logger, "error", () => {});
      t.mock.method(api.models.user, "findAll", async () => {
        throw new DatabaseBusyError();
      });

      const res = await api.request("GET", "/users");

      assert.equal(res.status, 503);
      assert.equal(res.body.error.message, "The service is busy. Please try again in a moment.");
    });

    test("unknown routes respond 404", async () => {
      const res = await api.request("GET", "/does-not-exist");

      assert.equal(res.status, 404);
    });
  });
});
