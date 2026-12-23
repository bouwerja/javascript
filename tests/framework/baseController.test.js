/**
 * FRAMEWORK TEST: BaseController (src/controllers/baseController.js): its
 * helpers, how handlers are found, and the request log it writes.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { BaseController } from "../../src/controllers/baseController.js";
import { protect } from "../../src/middleware/authorise.js";
import { errorHandler } from "../../src/middleware/errorHandler.js";
import { ROLES } from "../../src/constants/roles.js";
import {
  AbstractClassError,
  DatabaseError,
  ForbiddenError,
  InvalidArgumentError,
  MissingDependencyError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from "../../src/errors.js";
import { logger } from "../../src/utils/logger.js";
import { mockRequest, mockResponse } from "../helpers/index.js";

class ThingController extends BaseController {
  constructor({ thingModel = {} } = {}) {
    super("things", { thingModel });
  }

  async getById(req, res) {
    const id = this.id(req, "thing");
    if (id === 404) throw new NotFoundError("Thing");
    if (id === 500) throw new DatabaseError("Query on secret_internal_table failed");
    this.ok(res, { id });
  }

  async signIn(req, res) {
    this.identify(res, { id: 42, roleId: ROLES.USER });
    this.noContent(res);
  }

  async #helper() {
    return "not a handler";
  }
}

describe("creating a controller", () => {
  test("BaseController cannot be created directly", () => {
    assert.throws(() => new BaseController("things"), AbstractClassError);
  });

  test("a controller needs a name", () => {
    class Nameless extends BaseController {
      constructor() {
        super("");
      }
    }
    assert.throws(() => new Nameless(), InvalidArgumentError);
  });

  test("every dependency is required, and becomes a property", () => {
    class InvoiceController extends BaseController {
      constructor({ invoiceModel } = {}) {
        super("invoices", { invoiceModel });
      }
    }

    assert.throws(() => new InvoiceController(), {
      name: MissingDependencyError.name,
      message: "[InvoiceController] invoiceModel is required.",
    });
    const model = {};
    assert.equal(new InvoiceController({ invoiceModel: model }).invoiceModel, model);
  });
});

describe("handlerNames", () => {
  test("lists the public methods of the controller's classes, and nothing else", () => {
    class Base extends BaseController {
      constructor() {
        super("base");
      }
      list() {}
      static create() {}
      get count() {
        return 1;
      }
      #secret() {}
    }
    class Extended extends Base {
      archive() {}
    }

    assert.deepEqual(new Extended().handlerNames().sort(), ["archive", "list"]);
  });

  test("leaves out BaseController's own helpers", () => {
    assert.deepEqual(new ThingController().handlerNames().sort(), ["getById", "signIn"]);
  });
});

describe("receiving requests", () => {
  const controller = new ThingController();

  test("body() picks the named fields and ignores everything else", () => {
    const req = mockRequest({ body: { name: "Widget", roleId: 1, extra: true } });

    assert.deepEqual(controller.body(req, ["name", "price"]), { name: "Widget", price: undefined });
  });

  test("body() copes with a missing or non-object body", () => {
    assert.deepEqual(controller.body(mockRequest(), ["name"]), { name: undefined });
    assert.deepEqual(controller.body(mockRequest({ body: ["a"] }), ["name"]), { name: undefined });
  });

  test("query() picks from the query string", () => {
    const req = mockRequest({ query: { limit: "20", secret: "x" } });

    assert.deepEqual(controller.query(req, ["limit"]), { limit: "20" });
  });

  test("id() returns a positive whole number, or throws ValidationError naming the thing", () => {
    assert.equal(controller.id(mockRequest({ params: { id: "7" } }), "thing"), 7);
    assert.equal(controller.id(mockRequest({ params: { lineId: "3" } }), "line", "lineId"), 3);
    assert.throws(() => controller.id(mockRequest({ params: { id: "abc" } }), "thing"), {
      name: ValidationError.name,
      message: "Invalid thing id",
    });
  });

  test("currentUser() returns the signed-in user, or throws UnauthorizedError", () => {
    const user = { id: 3, roleId: ROLES.USER };

    assert.equal(controller.currentUser(mockRequest({ user })), user);
    assert.throws(() => controller.currentUser(mockRequest()), UnauthorizedError);
  });

  test("requireText() names the missing fields, or uses the message given", () => {
    assert.throws(() => controller.requireText({ name: " " }, ["name", "email"]), {
      message: "name and email are required",
    });
    assert.throws(() => controller.requireText({}, ["refreshToken"]), {
      message: "refreshToken is required",
    });
    assert.throws(() => controller.requireText({}, ["name"], "Name is required"), {
      message: "Name is required",
    });
    assert.doesNotThrow(() => controller.requireText({ name: "Widget" }, ["name"]));
  });
});

describe("responding", () => {
  const controller = new ThingController();

  test("ok(), created() and noContent() send the standard responses", () => {
    const ok = mockResponse();
    const created = mockResponse();
    const empty = mockResponse();

    controller.ok(ok, { id: 1 });
    controller.created(created, { id: 2 });
    controller.noContent(empty);

    assert.deepEqual([ok.statusCode, ok.body], [200, { success: true, code: 200, data: { id: 1 } }]);
    assert.deepEqual(
      [created.statusCode, created.body],
      [201, { success: true, code: 201, data: { id: 2 } }],
    );
    assert.deepEqual([empty.statusCode, empty.body], [204, undefined]);
  });
});

describe("the request log", () => {
  /** A small app: a protected route, a public one, a fake sign-in and the real error handler. */
  async function startApp() {
    const app = express();
    app.use((req, res, next) => {
      const role = req.get("x-test-role");
      if (role) req.user = { id: 3, name: "Alex", roleId: Number(role) };
      next();
    });
    const things = protect(new ThingController(), {
      getById: [ROLES.ADMIN, ROLES.USER],
      signIn: [ROLES.ADMIN],
    });
    const publicThings = new ThingController().handlers();
    app.get("/things/:id", things.getById);
    app.post("/sign-in", publicThings.signIn);
    app.use(errorHandler);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  /** Sends a request and waits for its record (written once the response is closed). */
  async function send(t, path, { role, method = "GET" } = {}) {
    const records = [];
    t.mock.method(logger, "request", (record) => records.push(record));
    t.mock.method(logger, "error", () => {});
    const app = await startApp();
    t.after(app.close);

    const res = await fetch(`${app.url}${path}`, {
      method,
      headers: role ? { "x-test-role": String(role) } : {},
    });
    await res.text();
    for (let i = 0; i < 50 && records.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return { res, records };
  }

  test("records method, path, status, time taken, user and the controller function", async (t) => {
    const { res, records } = await send(t, "/things/7?search=private", { role: ROLES.USER });

    assert.equal(res.status, 200);
    assert.equal(records.length, 1);
    const [record] = records;
    assert.equal(record.method, "GET");
    assert.equal(record.path, "/things/7"); // the query string is left out
    assert.equal(record.status, 200);
    assert.equal(record.action, "things.getById");
    assert.deepEqual(record.user, { id: 3, roleId: ROLES.USER });
    assert.equal(typeof record.durationMs, "number");
    assert.ok(record.ip);
    assert.equal(record.error, undefined);
  });

  test("gives every request an id, sent back in the X-Request-Id header", async (t) => {
    const { res, records } = await send(t, "/things/7", { role: ROLES.USER });

    assert.match(records[0].requestId, /^[0-9a-f-]{36}$/);
    assert.equal(res.headers.get("x-request-id"), records[0].requestId);
  });

  test("records a request refused by the role check, with the user", async (t) => {
    const { res, records } = await send(t, "/things/7", { role: ROLES.SERVICE });

    assert.equal(res.status, 403);
    assert.equal(records[0].status, 403);
    assert.deepEqual(records[0].user, { id: 3, roleId: ROLES.SERVICE });
    assert.deepEqual(records[0].error, {
      name: ForbiddenError.name,
      message: "You do not have permission to do this.",
    });
  });

  test("records a client error with its message", async (t) => {
    const { records } = await send(t, "/things/404", { role: ROLES.USER });

    assert.equal(records[0].status, 404);
    assert.deepEqual(records[0].error, { name: "NotFoundError", message: "Thing not found" });
  });

  test("records a server error by name only, and the main log carries the same request id", async (t) => {
    const records = [];
    t.mock.method(logger, "request", (record) => records.push(record));
    const errors = t.mock.method(logger, "error", () => {});
    const app = await startApp();
    t.after(app.close);

    const res = await fetch(`${app.url}/things/500`, { headers: { "x-test-role": "1" } });
    await res.text();
    for (let i = 0; i < 50 && records.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    assert.equal(records[0].status, 500);
    assert.deepEqual(records[0].error, { name: "DatabaseError" });
    assert.doesNotMatch(JSON.stringify(records[0]), /secret_internal_table/);
    assert.match(errors.mock.calls[0].arguments[0], new RegExp(`request ${records[0].requestId}`));
  });

  test("records the user a public request acted for, through identify()", async (t) => {
    const { res, records } = await send(t, "/sign-in", { method: "POST" });

    assert.equal(res.status, 204);
    assert.equal(records[0].action, "things.signIn");
    assert.deepEqual(records[0].user, { id: 42, roleId: ROLES.USER });
  });

  test("records a public request without a user as such", async (t) => {
    const records = [];
    t.mock.method(logger, "request", (record) => records.push(record));
    const controller = new (class extends BaseController {
      constructor() {
        super("open");
      }
      async ping(req, res) {
        this.noContent(res);
      }
    })();
    const app = express();
    app.get("/ping", controller.handlers().ping);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    await (await fetch(`http://127.0.0.1:${server.address().port}/ping`)).text();
    for (let i = 0; i < 50 && records.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    assert.equal(records[0].user, null);
    assert.equal(records[0].status, 204);
  });
});
