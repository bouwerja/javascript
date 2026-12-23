/**
 * FRAMEWORK TEST: the error handler (src/middleware/errorHandler.js) and the
 * response shape every API response uses:
 *
 *   { "success": true,  "code": 200, "data": ... }
 *   { "success": false, "code": 404, "error": { "message": "..." } }
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { errorHandler } from "../../src/middleware/errorHandler.js";
import {
  DatabaseBusyError,
  DatabaseError,
  NotFoundError,
  ValidationError,
} from "../../src/errors.js";
import { ROLES } from "../../src/constants/roles.js";
import { logger } from "../../src/utils/logger.js";
import { buildUser, mockRequest, mockResponse, startTestServer } from "../helpers/index.js";

/** Runs the error handler on one error and returns the response. */
function handle(err) {
  const res = mockResponse();
  errorHandler(err, mockRequest(), res, () => {});
  return res;
}

describe("error handler", () => {
  test("a client error responds with its status as `code`, and its own message", (t) => {
    t.mock.method(logger, "error", () => {});

    const res = handle(new NotFoundError("User"));

    assert.equal(res.statusCode, 404);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 404);
    assert.equal(res.body.error.message, "User not found");
  });

  test("a server error responds 500 with `code` 500 and hides its message", (t) => {
    t.mock.method(logger, "error", () => {});

    const res = handle(new DatabaseError("Query on secret_internal_table failed"));

    assert.deepEqual(
      { status: res.statusCode, code: res.body.code, message: res.body.error.message },
      { status: 500, code: 500, message: "Internal Server Error" },
    );
  });

  test("a server error marked `expose` keeps its message, with its own status", (t) => {
    t.mock.method(logger, "error", () => {});

    const res = handle(new DatabaseBusyError());

    assert.equal(res.statusCode, 503);
    assert.equal(res.body.code, 503);
    assert.match(res.body.error.message, /busy/);
  });

  test("an error without a usable status responds 500, and `code` says the same", (t) => {
    t.mock.method(logger, "error", () => {});

    const res = handle(Object.assign(new Error("odd"), { status: 42 }));

    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, 500);
  });

  test("`code` is always the HTTP status, never a database error code", (t) => {
    t.mock.method(logger, "error", () => {});

    const res = handle(new DatabaseError("Failed", { code: "ER_BAD_NULL_ERROR" }));

    assert.equal(res.body.code, 500);
    assert.doesNotMatch(JSON.stringify(res.body), /ER_BAD_NULL_ERROR/);
  });

  test("the keys come in the documented order: success, code, error", () => {
    assert.deepEqual(Object.keys(handle(new ValidationError("Name is required")).body), [
      "success",
      "code",
      "error",
    ]);
  });

  describe("stack traces", () => {
    let previous;
    beforeEach(() => {
      previous = process.env.NODE_ENV;
    });
    afterEach(() => {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    });

    test("are included in development only", () => {
      process.env.NODE_ENV = "development";
      assert.equal(typeof handle(new ValidationError("x")).body.error.stack, "string");

      process.env.NODE_ENV = "production";
      assert.equal(handle(new ValidationError("x")).body.error.stack, undefined);
    });
  });
});

describe("response shape over HTTP", () => {
  let api;

  beforeEach(async () => {
    api = await startTestServer();
  });

  afterEach(async () => {
    await api.close();
  });

  test("200 and 201 carry `code` equal to the status, before `data`", async () => {
    const created = await api.request("POST", "/users", { body: buildUser() });
    const fetched = await api.request("GET", `/users/${created.body.data.id}`);

    assert.deepEqual([created.status, created.body.code], [201, 201]);
    assert.deepEqual([fetched.status, fetched.body.code], [200, 200]);
    assert.deepEqual(Object.keys(fetched.body), ["success", "code", "data"]);
  });

  test("every kind of error carries `code` equal to the status", async (t) => {
    t.mock.method(logger, "error", () => {});

    const responses = {
      400: await api.request("POST", "/users", { body: "{not json" }),
      401: await api.request("GET", "/users", { auth: false }),
      403: await api.request("GET", "/users", { role: ROLES.USER }),
      404: await api.request("GET", "/users/999999"),
      409: await (async () => {
        const user = buildUser();
        await api.request("POST", "/users", { body: user });
        return api.request("POST", "/users", { body: user });
      })(),
    };
    const unknownRoute = await api.request("GET", "/no-such-route");

    for (const [status, res] of Object.entries(responses)) {
      assert.equal(res.status, Number(status));
      assert.deepEqual([res.body.success, res.body.code], [false, Number(status)], `for ${status}`);
    }
    assert.deepEqual([unknownRoute.status, unknownRoute.body.code], [404, 404]);
  });

  test("204 has no body at all", async () => {
    const user = await api.models.user.create(buildUser({ password: "correct-horse-battery-staple" }));
    const login = await api.request("POST", "/auth/login", {
      auth: false,
      body: { email: user.email, password: "correct-horse-battery-staple" },
    });

    const res = await api.request("POST", "/auth/logout", {
      auth: false,
      body: { refreshToken: login.body.data.refreshToken },
    });

    assert.equal(res.status, 204);
    assert.equal(res.text, "");
  });
});
