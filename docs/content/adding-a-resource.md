---
title: Adding a resource
summary: A complete, working walkthrough: an invoices table with list, get and create endpoints, role checks, request logging and tests.
files: src/db/schema/, src/models/, src/controllers/, src/constants/access.js, src/routes/
---

Follow these steps in order. Each one names the file to create or change. At the end, `npm test` runs the new tests, and the endpoints are live at `{{apiPrefix}}/invoices`.

## 1. Define the table

```js src/db/schema/invoices.js
import { mysqlTable, int, varchar, timestamp, index } from "drizzle-orm/mysql-core";
import { users } from "./users.js";

/** Invoices. Amounts are stored in cents (R1 500,00 is 150000) to avoid rounding errors. */
export const invoices = mysqlTable(
  "invoices",
  {
    id: int("id").autoincrement().primaryKey(),
    number: varchar("number", { length: 32 }).notNull().unique(),
    customerName: varchar("customer_name", { length: 255 }).notNull(),
    amountCents: int("amount_cents").notNull(),
    status: varchar("status", { length: 16 }).notNull().default("draft"),
    createdBy: int("created_by").references(() => users.id),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [index("invoices_created_by_idx").on(table.createdBy)],
);
```

Every table needs an `id` column like this one: the models and tests rely on it.

## 2. Register the table

Add two lines to `src/db/index.js`:

```js src/db/index.js
import * as invoicesSchema from "./schema/invoices.js";

export const schema = {
  ...eventLogSchema,
  ...usersSchema,
  ...refreshTokensSchema,
  ...invoicesSchema,
};
```

## 3. Write the model

The model is the only code that talks to the table. It extends `BaseModel`, which gives it `findById`, `findAll`, `insertRecord` and the other [storage methods](models#storage-methods), all audited.

```js src/models/invoiceModel.js
import { invoices } from "../db/schema/invoices.js";
import { BaseModel } from "./baseModel.js";
import { ValidationError } from "../errors.js";

const STATUSES = ["draft", "sent", "paid"];

export class InvoiceModel extends BaseModel {
  constructor(db, table = invoices) {
    super(db, table, { resourceName: "Invoice" });
  }

  // Only these fields leave the model.
  toRecord(row) {
    return {
      id: row.id,
      number: row.number,
      customerName: row.customerName,
      amountCents: row.amountCents,
      status: row.status,
      createdAt: row.createdAt,
    };
  }

  async create({ number, customerName, amountCents, createdBy }) {
    return this.insertRecord(
      {
        number: requireText(number, "Invoice number"),
        customerName: requireText(customerName, "Customer name"),
        amountCents: requireAmount(amountCents),
        createdBy,
      },
      this.table,
      { conflictMessage: "An invoice with this number already exists" },
    );
  }

  async setStatus(id, status) {
    if (!STATUSES.includes(status)) {
      throw new ValidationError(`Status must be one of: ${STATUSES.join(", ")}`);
    }
    return this.updateRecord(id, { status });
  }
}

/* ---------- Data rules (module-private helpers) ---------- */

function requireText(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`${label} is required`);
  }
  return value.trim();
}

function requireAmount(value) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ValidationError("Amount must be a positive whole number of cents");
  }
  return value;
}
```

`resourceName: "Invoice"` is what produces "Invoice not found" when `findById` finds nothing.

## 4. Register the model

```js src/register.js
import { InvoiceModel } from "./models/invoiceModel.js";

export const modelClasses = {
  user: UserModel,
  refreshToken: RefreshTokenModel,
  invoice: InvoiceModel,
};
```

Routes now receive it as `models.invoice`, and every test server gets an in-memory copy automatically.

## 5. Write the controller

The controller extends `BaseController`, which gives it the methods for reading requests (`this.body`, `this.id`, `this.currentUser`) and responding (`this.ok`, `this.created`), and records every request in the controller log.

```js src/controllers/invoiceController.js
import { BaseController } from "./baseController.js";

export class InvoiceController extends BaseController {
  constructor({ invoiceModel } = {}) {
    super("invoices", { invoiceModel });
  }

  async list(req, res) {
    this.ok(res, await this.invoiceModel.findAll());
  }

  async getById(req, res) {
    this.ok(res, await this.invoiceModel.findById(this.id(req, "invoice")));
  }

  async create(req, res) {
    // Only these fields reach the model; anything else in the body is ignored.
    const { number, customerName, amountCents } = this.body(req, [
      "number",
      "customerName",
      "amountCents",
    ]);

    const invoice = await this.invoiceModel.create({
      number,
      customerName,
      amountCents,
      createdBy: this.currentUser(req).id,
    });

    this.created(res, invoice);
  }
}
```

- `super("invoices", { invoiceModel })` names the controller (as in `src/constants/access.js`) and makes `this.invoiceModel` available. Forgetting to pass the model stops the server with a clear message.
- There is no `if (!invoice)` check: `findById` throws `NotFoundError` itself, and the error handler turns it into a 404.

## 6. Decide who may call each function

Add one entry to `ACCESS`, named as in `super("invoices", ...)`, with one list of roles per handler:

```js src/constants/access.js
  invoices: Object.freeze({
    list: Object.freeze([ROLES.ADMIN, ROLES.USER]),
    getById: Object.freeze([ROLES.ADMIN, ROLES.USER]),
    create: Object.freeze([ROLES.ADMIN]),
  }),
```

If you forget a function, the server refuses to start and names it. See [Routes and roles](routes-and-roles#startup-checks).

## 7. Add the routes

```js src/routes/invoiceRoutes.js
import { Router } from "express";
import { ACCESS } from "../constants/access.js";
import { InvoiceController } from "../controllers/invoiceController.js";
import { protect } from "../middleware/authorise.js";

export function createInvoiceRoutes({ models }) {
  const invoices = protect(new InvoiceController({ invoiceModel: models.invoice }), ACCESS.invoices);

  const router = Router();

  router.get("/", invoices.list);
  router.get("/:id", invoices.getById);
  router.post("/", invoices.create);

  return router;
}
```

`protect()` checks the access lists against the controller's handlers when the server starts, and returns the handlers with the role check and the request log in front of each.

## 8. Mount the routes

In `src/routes/index.js`, import the routes and mount them **below** `router.use(authenticate)`, next to `/users`:

```js src/routes/index.js
import { createInvoiceRoutes } from "./invoiceRoutes.js";

// ...
router.use("/users", createUserRoutes({ models }));
router.use("/invoices", createInvoiceRoutes({ models }));
```

## 9. Create the table in the database

```bash
ENV_FILE=.env.development npm run db:generate
ENV_FILE=.env.development npm run db:migrate
```

Commit the new file that `db:generate` creates in `drizzle/`. With the mock database you can skip this step, but creating an invoice then fails, because nothing is really stored (see [Database](database#mock-mode)).

## 10. Try it

With `AUTH_DEV_BYPASS=true` you are an admin, so this works without a token:

```bash
curl -X POST {{apiUrl}}/invoices \
  -H "Content-Type: application/json" \
  -d '{"number":"INV-0001","customerName":"Acme (Pty) Ltd","amountCents":150000}'
```

```json
{
  "success": true,
  "code": 201,
  "data": {
    "id": 1,
    "number": "INV-0001",
    "customerName": "Acme (Pty) Ltd",
    "amountCents": 150000,
    "status": "draft",
    "createdAt": "2026-12-21T08:00:00.000Z"
  }
}
```

## 11. Add a test data builder

```js tests/helpers/builders.js
/** Valid input for InvoiceModel.create() or POST /invoices. */
export function buildInvoice(overrides = {}) {
  const n = nextSequence();
  return {
    number: `INV-${String(n).padStart(4, "0")}`,
    customerName: `Customer ${n}`,
    amountCents: 150000,
    ...overrides,
  };
}
```

## 12. Write the tests

This file tests the whole path over HTTP: routing, role checks, the controller and the model.

```js tests/<your-name>/integration/invoiceApi.test.js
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

  test("an admin can create an invoice, which starts as a draft", async () => {
    const res = await api.request("POST", "/invoices", { body: buildInvoice() });

    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, "draft");
  });

  test("a user may not create an invoice", async () => {
    const res = await api.request("POST", "/invoices", {
      body: buildInvoice(),
      role: ROLES.USER,
    });

    assert.equal(res.status, 403);
  });

  test("a duplicate invoice number is refused", async () => {
    const invoice = buildInvoice();
    await api.request("POST", "/invoices", { body: invoice });

    const res = await api.request("POST", "/invoices", { body: invoice });

    assert.equal(res.status, 409);
    assert.equal(res.body.error.message, "An invoice with this number already exists");
  });

  test("a missing invoice responds 404", async () => {
    const res = await api.request("GET", "/invoices/999");

    assert.equal(res.status, 404);
    assert.equal(res.body.error.message, "Invoice not found");
  });
});
```

Run it on its own with `node --test tests/<your-name>/integration/invoiceApi.test.js`, then run everything with `npm test`. [Testing](testing) shows model and controller tests too.

## Checklist

- Table in `src/db/schema/` and registered in `src/db/index.js`
- Model extends `BaseModel`, with `resourceName` and `toRecord()`
- Model registered in `src/register.js`
- Controller extends `BaseController`, passes its model to `super(...)` and picks request fields with `this.body()`
- One access list per controller function in `src/constants/access.js`
- Routes take their handlers from `protect(controller, ACCESS.invoices)` and are mounted below `router.use(authenticate)`
- Migration generated, applied and committed
- Builder and tests, including a 403 test for a role that is not allowed
