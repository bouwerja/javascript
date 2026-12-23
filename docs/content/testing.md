---
title: Testing
summary: Tests run without a database, an env file or the network. They use real models with in-memory storage and a real HTTP server.
files: tests/, tests/helpers/, tests/_template/
---

## Running tests

| Command | Runs |
|---|---|
| `npm test` | Every test |
| `npm run test:watch` | Every test, again each time you save |
| `npm run test:models` | Every `models/` folder |
| `npm run test:controllers` | Every `controllers/` folder |
| `npm run test:integration` | Every `integration/` folder |
| `npm run test:framework` | The framework's own tests |
| `npm run test:coverage` | Every test, with a coverage report for `src/` |

One file, or only your own tests:

```bash
node --test tests/alex/integration/invoiceApi.test.js
node --test "tests/alex/**/*.test.js"
```

To run a single test while debugging, change `test(` to `test.only(` and run `npm run test:only`.

## Your test folder

Every developer has their own folder, so nobody's tests get in anyone else's way:

```text
tests/
  alex/
    models/        a model on its own, with in-memory storage
    controllers/   a controller on its own, with a fake request and response
    integration/   the whole app over HTTP: routes, roles, controllers and models
```

Start a file by copying one from `tests/_template/` and renaming it to `<thing>.test.js`. Only files ending in `.test.js` are run.

## Which kind of test?

| I want to check… | Folder | Main helper |
|---|---|---|
| A model's rules: cleaning input, duplicates, the audit log | `models/` | `createInMemoryModel(Model)` |
| A controller's input checks and status codes | `controllers/` | `mockRequest()`, `mockResponse()` |
| A whole request: URL, sign-in, roles, error responses | `integration/` | `startTestServer()` |

If in doubt, write an integration test: it checks the most for the least effort.

## A model test

```js tests/alex/models/invoiceModel.test.js
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { InvoiceModel } from "../../../src/models/invoiceModel.js";
import { ValidationError } from "../../../src/errors.js";
import { createInMemoryModel, buildInvoice } from "../../helpers/index.js";

describe("InvoiceModel", () => {
  test("trims the customer name", async () => {
    const { model } = createInMemoryModel(InvoiceModel);

    const invoice = await model.create(buildInvoice({ customerName: "  Acme (Pty) Ltd  " }));

    assert.equal(invoice.customerName, "Acme (Pty) Ltd");
  });

  test("writes every new invoice to the audit log", async () => {
    const { model, auditLog } = createInMemoryModel(InvoiceModel);

    const invoice = await model.create(buildInvoice());

    assert.equal(auditLog[0].operationType, "INSERT");
    assert.equal(auditLog[0].primaryKeyId, invoice.id);
  });

  test("refuses an unknown status", async () => {
    const { model } = createInMemoryModel(InvoiceModel);
    const invoice = await model.create(buildInvoice());

    await assert.rejects(model.setStatus(invoice.id, "lost"), ValidationError);
  });
});
```

`createInMemoryModel` gives you the **real** model, with storage in memory that follows the table's rules: required columns, lengths, unique values and defaults. It returns `{ model, auditLog, rows, seed }`.

## A controller test

```js tests/alex/controllers/invoiceController.test.js
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { InvoiceController } from "../../../src/controllers/invoiceController.js";
import { InvoiceModel } from "../../../src/models/invoiceModel.js";
import { createInMemoryModel, buildInvoice, mockRequest, mockResponse } from "../../helpers/index.js";

describe("invoiceController", () => {
  test("create responds 201 and records who created the invoice", async () => {
    const { model, rows } = createInMemoryModel(InvoiceModel);
    const controller = new InvoiceController({ invoiceModel: model });
    const res = mockResponse();

    await controller.create(mockRequest({ body: buildInvoice(), user: { id: 7, roleId: 1 } }), res);

    assert.equal(res.statusCode, 201);
    assert.equal(rows()[0].createdBy, 7);
  });
});
```

Calling the methods directly tests the controller's own logic; the role check and the request log are added by `protect()` and are covered by integration tests. Controllers throw errors rather than responding, so test failures with `assert.rejects`:

```js
await assert.rejects(controller.getById(mockRequest({ params: { id: "999" } }), mockResponse()), NotFoundError);
```

## An integration test

```js tests/alex/integration/invoiceApi.test.js
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { ROLES } from "../../../src/constants/roles.js";
import { startTestServer, buildInvoice } from "../../helpers/index.js";

describe("Invoices API", () => {
  let api;

  beforeEach(async () => {
    api = await startTestServer();
  });

  afterEach(async () => {
    await api.close();
  });

  test("a user may not create an invoice", async () => {
    const res = await api.request("POST", "/invoices", {
      body: buildInvoice(),
      role: ROLES.USER,
    });

    assert.equal(res.status, 403);
  });

  test("a request without a token is refused", async () => {
    const res = await api.request("GET", "/invoices", { auth: false });

    assert.equal(res.status, 401);
  });
});
```

`api.request(method, path, options)` signs in as an **admin** by default, with a real access token:

| Option | Effect |
|---|---|
| `{ body: {...} }` | Sends a JSON body |
| `{ role: ROLES.USER }` | Signs in as that role instead, to test `403` |
| `{ auth: false }` | Sends no token, to test `401` and the public `/auth` routes |
| `{ headers: {...} }` | Adds headers |

It returns `{ status, body, text, headers }`. The server also gives you `api.models` (to create data directly) and `api.stores` (to look at stored rows and the audit log, for example `api.stores.invoice.rows()`).

To check who a change is recorded against, read the store's audit log. Each entry has `userId`, `action` and `requestId`, as in `event_log`. Add `testUserFor` to the helpers import:

```js
test("records who created the invoice", async () => {
  const res = await api.request("POST", "/invoices", { body: buildInvoice() });

  const entry = api.stores.invoice.auditLog.at(-1);
  assert.equal(entry.userId, testUserFor(ROLES.ADMIN).id); // the user request() signed in as
  assert.equal(entry.action, "invoices.create");
  assert.equal(entry.requestId, res.headers.get("x-request-id"));
});
```

In model tests there is no request, so `userId`, `action` and `requestId` are `null`. To test a model as a user, wrap the call in `runWithAuditContext({ userId: 7, action: "invoices.create" }, () => ...)` from `src/utils/auditContext.js`.

## Helpers

Import them all from `tests/helpers/index.js`.

| Helper | What it gives you |
|---|---|
| `createInMemoryModel(Model)` | A real model with in-memory storage: `{ model, auditLog, rows, seed }` |
| `startTestServer()` | The real app on a random port, with in-memory storage for every registered model |
| `buildUser(overrides)` | Valid user input with a unique email. Add a builder like it for each resource |
| `TEST_PASSWORD` | A password that meets the rules |
| `nextSequence()` | A counter for unique values in your own builders |
| `mockRequest({ params, query, body, user })` | A fake request for controller tests |
| `mockResponse()` | A fake response; read `res.statusCode` and `res.body` |
| `TEST_USERS`, `testUserFor(roleId)` | The test user for each role (ids 901 to 903), present on every test server |

Because every test server starts with those test users, compare user counts before and after an action rather than expecting an exact number.

## Custom queries in tests

In-memory models support every [storage method](models#storage-methods). A model method that queries `this.db` directly throws `UnsupportedOperationError` in tests, with a message saying so. Replace it for that test:

```js
test("lists overdue invoices", async (t) => {
  const { model } = createInMemoryModel(InvoiceModel);
  t.mock.method(model, "findUnpaidOlderThan", async () => [{ id: 1, number: "INV-0001" }]);

  // ... the rest of the test ...
});
```

## Controlling time

Never wait in a test. Move the clock instead:

```js
test("a token expires after 15 minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });

  // ... create the token ...

  t.mock.timers.tick(15 * 60 * 1000 + 1);

  // ... check that it is refused ...
});
```

## Rules

- **Never import `src/db/index.js` in a test.** It opens a database connection. If `npm test` hangs after the results, that import is the likely cause.
- **Every test asserts something.** A test that only logs always passes.
- **One behaviour per test,** with a name that says the expected outcome: "responds 404 for a missing invoice".
- **Use the builders,** and override only what the test is about.
- **Keep tests independent.** Create fresh models or servers in each test or in `beforeEach`.
- **Test errors by class:** `await assert.rejects(model.findById(999), NotFoundError)`.
