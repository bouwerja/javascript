---
title: Models
summary: Models are the only code that talks to the database. Every model extends BaseModel, which gives it audited storage methods.
files: src/models/baseModel.js, src/models/userModel.js, src/models/extensions/
---

## A model in one minute

```js src/models/invoiceModel.js
import { invoices } from "../db/schema/invoices.js";
import { BaseModel } from "./baseModel.js";

export class InvoiceModel extends BaseModel {
  constructor(db, table = invoices) {
    super(db, table, { resourceName: "Invoice" });
  }

  toRecord(row) {
    return { id: row.id, number: row.number, status: row.status };
  }
}
```

That is all it takes to get `findById`, `findAll`, `insertRecord` and the rest. The complete version is in [Adding a resource](adding-a-resource#3-write-the-model).

## Storage methods

Every model inherits these. None of them returns `null`: a missing record is always an error.

| Method | Returns | Throws |
|---|---|---|
| `findById(id)` | The record | `NotFoundError` if it does not exist |
| `findAll()` | Every record (an empty array if there are none) | `DatabaseError` |
| `findOneBy({ email })` | The first record whose fields match | `NotFoundError` if none matches |
| `findAllBy({ status: "paid" })` | The matching records (possibly an empty array) | `DatabaseError` |
| `findRowsBy({ id })` | The matching raw rows, without `toRecord()`; for use inside models only | `DatabaseError` |
| `insertRecord(payload)` | The new record | `ConflictError` for a duplicate, otherwise `DatabaseError` |
| `updateRecord(id, changes)` | The updated record | `NotFoundError`, `ConflictError` or `DatabaseError` |
| `updateRecordIf(id, { usedAt: null }, changes)` | `true` if the row still matched and was updated, `false` if not (nothing changed or audited) | `ConflictError` or `DatabaseError` |
| `updateRecordsBy({ userId: 7 }, changes)` | How many rows were updated, with one `UPDATE` in one transaction | `ConflictError` or `DatabaseError` |
| `deleteRecord(id)` | Nothing | `NotFoundError` or `DatabaseError` |
| `deleteRecords([id, ...])` | How many were deleted; missing ids are skipped | `DatabaseError` |

In `findOneBy`, `findAllBy`, `findRowsBy`, `updateRecordIf` and `updateRecordsBy`, every key must be a column of the table, and `null` matches `NULL`:

```js
const drafts = await invoiceModel.findAllBy({ status: "draft" });
const unassigned = await invoiceModel.findAllBy({ createdBy: null });
```

Pass `{ conflictMessage }` to choose the 409 message for a duplicate:

```js
await this.insertRecord(payload, this.table, {
  conflictMessage: "An invoice with this number already exists",
});
```

## Choosing what leaves the model

`toRecord(row)` decides which fields controllers, and therefore clients, ever see. List them one by one, so a new column (such as a password hash) is never sent by accident.

```js
toRecord(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    roleId: row.roleId,
    createdAt: row.createdAt,
  };
}
```

## Data rules

Clean and check input inside the model, in small private functions at the bottom of the file, and throw `ValidationError` when something is wrong. Then every caller (controllers, jobs, scripts) gets the same rules.

```js src/models/userModel.js
function normaliseEmail(email) {
  if (typeof email !== "string" || email.trim() === "") {
    throw new ValidationError("Email must be a non-empty string");
  }
  return email.trim().toLowerCase();
}
```

## Custom queries

When the storage methods are not enough, write a Drizzle query against `this.db`, wrapped in `this.runQuery(...)`. `runQuery` turns a database failure into a `ConflictError`, `DatabaseTimeoutError`, `DatabaseBusyError` or `DatabaseError`, like the storage methods do.

```js src/models/invoiceModel.js
import { and, eq, lt } from "drizzle-orm";

async findUnpaidOlderThan(date) {
  const rows = await this.runQuery(() =>
    this.db
      .select()
      .from(invoices)
      .where(and(eq(invoices.status, "sent"), lt(invoices.createdAt, date))),
  );

  return rows.map((row) => this.toRecord(row));
}
```

> [!WARNING]
> Custom queries are **not audited**. Use them for reading. To change data, use `insertRecord`, `updateRecord`, `deleteRecord` or `deleteRecords`, so the change is written to the audit log.

`UserModel.search()` is a longer example, with optional filters and paging.

## Missing records

Never return `null` to mean "not found". Throw:

```js
async findByNumber(number) {
  return this.findOneBy({ number });               // throws NotFoundError("Invoice") itself
}

async findFirstCreatedBy(userId) {
  const [row] = await this.findRowsBy({ createdBy: userId });
  if (!row) {
    throw new NotFoundError(this.resourceName);    // "Invoice not found"
  }
  return this.toRecord(row);
}
```

## The audit log

Every `insertRecord`, `updateRecord`, `deleteRecord` and `deleteRecords` call also writes a row to `event_log`, in the same transaction. If the change fails, no audit row is left behind.

| Column | Example |
|---|---|
| `event_date` | When the change was made |
| `db_schema` | `InvoiceModel` (the model that made the change) |
| `table_name` | `invoices` |
| `operation_type` | `INSERT`, `UPDATE` or `DELETE` |
| `primary_key_id` | `42` |
| `change_data` | The fields that were written (empty for deletes) |
| `user_id` | `7`: the signed-in user who made the change |
| `action` | `invoices.create`: the controller function or job that made it |
| `request_id` | The request's `X-Request-Id`, the same id as its line in the [controller log](logging#the-controller-log) |

Fields that must never appear in the log, such as password hashes, go in `sensitiveFields`. The log then records that they changed, as `"[REDACTED]"`, but not their value:

```js
super(db, table, { resourceName: "User", sensitiveFields: ["passwordHash"] });
```

### Who made the change

You never pass a user to a model. Every controller handler and every scheduled job runs inside an **audit context** that holds the user, the action and the request id, and `BaseModel` reads it when it writes the audit row. The context follows the code through every `await`, so requests running at the same time never mix.

| The change is made by | `user_id` | `action` | `request_id` |
|---|---|---|---|
| A signed-in user (JWT) | Their id | `invoices.create` | The request's id |
| A static API token (`API_TOKENS`) | `NULL`: the token has no user | `invoices.create` | The request's id |
| Signing in, refreshing or signing out | The user signing in | `auth.login`, `auth.refresh`, `auth.logout` | The request's id |
| A scheduled job | `0` (`JOBS_USER_ID`) | `job:send-invoice-reminders` | `NULL` |
| Anything else (`npm run scripting`, code outside a handler) | `NULL` | `NULL` | `NULL` |

`JOBS_USER_ID` is in `src/constants/systemUsers.js`. It is `0` because MySQL never gives 0 to a row it numbers itself, so a job's change can never be mistaken for a person's.

What did user 7 change on 21 December?

```sql
SELECT event_date, action, operation_type, table_name, primary_key_id, change_data
FROM event_log
WHERE user_id = 7 AND event_date >= '2026-12-21' AND event_date < '2026-12-22'
ORDER BY id;
```

> After adding these columns to an existing database, run `npm run db:generate` and `npm run db:migrate`. Until then, `/health` reports the three missing columns.

## Changing a row only if nothing else has

Reading a row, checking it in JavaScript and then updating it leaves a gap: two requests can both read "unused" and both update. `updateRecordIf` puts the check in the `UPDATE` itself, so the database checks and changes the row in one step, and of two requests at the same moment exactly one gets `true`:

```js
async markPaid(id) {
  // UPDATE invoices SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'sent'
  const paid = await this.updateRecordIf(id, { status: "sent" }, { status: "paid", paidAt: new Date() });
  if (!paid) {
    throw new ConflictError("This invoice is not waiting for payment");
  }
}
```

`RefreshTokenModel.rotate()` uses it to make each refresh token work once.

## Updating many rows

`updateRecordsBy(criteria, changes)` updates every matching row with one `UPDATE`, in one transaction with one audit row per row, so either all of them change or none do. It refuses to run without criteria, so it can never update a whole table by mistake. Use it for small sets (a user's sessions, an invoice's lines); for thousands of rows, work in batches.

```js
await this.updateRecordsBy({ invoiceId: 42, status: "draft" }, { status: "sent" });
```

## Deleting many rows

`deleteRecords(ids)` deletes many rows in one transaction, with one audit row each. Pass at most a few thousand ids at a time; for more, work in batches. `RefreshTokenModel.deleteExpired()` shows how.

```js
const deleted = await invoiceModel.deleteRecords([4, 9, 12]); // 2 if id 12 did not exist
```

## Using a model outside a route

Jobs and scripts create models directly:

```js
import { db } from "../../db/index.js";
import { InvoiceModel } from "../../models/invoiceModel.js";

const invoices = new InvoiceModel(db);
```

Inside a scheduled job, use the `db` that `runJob` gives you instead. See [Scheduled jobs](scheduled-jobs).

Changes made outside a request handler or a job, such as in `npm run scripting`, are recorded with no user. To record them against someone, run the code inside an audit context:

```js
import { runWithAuditContext } from "../src/utils/auditContext.js";

await runWithAuditContext({ userId: 7, action: "script:import-invoices" }, () =>
  invoices.create({ ... }),
);
```

## Models for external services

A model that calls another system (a mail provider, a payment gateway, a partner API) goes in `src/models/extensions/`.

- Read API keys from `process.env` **inside** the constructor or method, not at the top of the file, so tests can import it without the keys.
- Throw `ResponseError` (502) when the other system answers with something unexpected.
- Extend `BaseModel` only if it also stores data, so its writes are audited.
