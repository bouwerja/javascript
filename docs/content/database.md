---
title: Database
summary: Tables are defined in code with Drizzle, changed through migrations, and can be replaced by a mock that prints SQL.
files: src/db/, drizzle.config.js
---

## Defining a table

One file per table in `src/db/schema/`. A complete example is in [Adding a resource](adding-a-resource#1-define-the-table).

| Column type | Drizzle | Notes |
|---|---|---|
| Whole number | `int("name")` | Ids, counts, amounts in cents |
| Short text | `varchar("name", { length: 255 })` | Names, emails, codes |
| Long text | `text("name")` | Notes, descriptions |
| Yes or no | `boolean("name")` | Stored as `tinyint(1)` |
| Date and time | `timestamp("name")` | `.defaultNow()` sets it on insert |
| Exact decimal | `decimal("name", { precision: 12, scale: 2 })` | Read back as a string; prefer whole cents in an `int` |
| JSON | `json("name")` | Flexible data; cannot be indexed |

| Modifier | Meaning |
|---|---|
| `.notNull()` | Required |
| `.default(value)` | Value used when none is given |
| `.unique()` | No two rows may have the same value (a duplicate gives `409`) |
| `.references(() => users.id)` | Must point at an existing row in another table |
| `.autoincrement().primaryKey()` | The `id` column every table needs |

Columns use `camelCase` names in JavaScript and `snake_case` names in MySQL: `customerName: varchar("customer_name", ...)`.

## Registering a table

Import the file in `src/db/index.js` and add it to `schema`:

```js src/db/index.js
import * as invoicesSchema from "./schema/invoices.js";

export const schema = {
  ...eventLogSchema,
  ...usersSchema,
  ...refreshTokensSchema,
  ...invoicesSchema,
};
```

## Migrations

A migration is a SQL file that moves a database from one version of the schema to the next. drizzle-kit writes them for you by comparing `src/db/schema/` with the previous migrations.

| Command | What it does |
|---|---|
| `npm run db:generate` | Writes a new migration into `drizzle/` from your schema changes. Commit it. |
| `npm run db:migrate` | Applies every migration the database has not had yet |
| `npm run db:push` | Changes the database to match the schema directly, without a migration. Development databases only |
| `npm run db:studio` | Opens a browser view of the database |

drizzle-kit reads the database settings from `.env`, or from the file named in `ENV_FILE`. On your machine, that is usually `.env.development`:

```bash
ENV_FILE=.env.development npm run db:generate
ENV_FILE=.env.development npm run db:migrate
```

> [!WARNING]
> Never edit a migration that has already been applied anywhere. Change the schema and generate a new one.

## Mock mode

With `DB_MODE=mock` (the default when `NODE_ENV=development`), no database is needed. Every `SELECT`, `INSERT`, `UPDATE` and `DELETE` is printed to the console with its values, and not run:

```text
DEBUG [Database] select `id`, `name`, `email` from `users` where `users`.`id` = 7
DEBUG [Database] update `users` set `name` = 'New Name' where `users`.`id` = 7
```

Use it to check routes, role checks, validation and the SQL your code produces. Its limits:

- **Reads return placeholder data**, not real records.
- **Creating a record fails with a 500**, because nothing is stored and no new id comes back. Use a real database to test creating records, or write a test (tests use in-memory storage that works fully).
- **The refresh-token clean-up job stops at its first query**, for the same reason.

Switch to MySQL with `DB_MODE=mysql` and the `DB_` settings. See [Quick start](quick-start#5-connect-a-real-database).

## Connection limits and query timeouts

Three settings in the env file protect the API and the database when things get busy or slow:

```env .env
DB_CONNECTION_LIMIT=10
DB_QUEUE_LIMIT=100
DB_QUERY_TIMEOUT_SECONDS=30
```

| Setting | What happens at the limit | The client gets |
|---|---|---|
| `DB_CONNECTION_LIMIT` | Every connection is busy, so new queries wait in a queue | Nothing yet; the request just waits |
| `DB_QUEUE_LIMIT` | The queue is full, so the query fails straight away with `DatabaseBusyError` | `503` "The service is busy. Please try again in a moment." |
| `DB_QUERY_TIMEOUT_SECONDS` | The query is stopped with `DatabaseTimeoutError` | `503` "The request took too long. Please try again later." |

The timeout applies to every query, including those inside transactions, scheduled jobs and scripts. MySQL is also told to stop a `SELECT` (`max_execution_time`) or a wait for a locked row (`innodb_lock_wait_timeout`) at the same limit, so a stopped query does not keep the database busy. Both 503 errors are written to the log with the original database error.

The server logs the limits it uses at startup:

```text
INFO  [Database] Up to 10 connection(s); up to 100 request(s) waiting for one; queries time out after 30 s.
```

### Choosing the numbers

- **Connections:** MySQL accepts 151 connections by default (`max_connections`). Every server, and every scheduled job while it runs, opens up to `DB_CONNECTION_LIMIT`. Keep the total below MySQL's limit, with room to spare for other tools: two servers running one job each at 10 connections use up to 40.
- **Queue:** about ten times the connection limit is a sensible start. A bigger queue makes clients wait longer instead of getting a quick "busy" answer they can retry.
- **Timeout:** long enough for your slowest normal query, short enough that a stuck one does not hold a connection. 30 seconds suits most APIs; reports may need a dedicated job instead of a longer limit.

> [!NOTE]
> Mock mode ignores these limits: nothing is run, so nothing can wait or time out. Tests use in-memory storage and ignore them too.

## Tables every project needs

| Table | Why |
|---|---|
| `event_log` | The audit log. `BaseModel` writes a row here for every change, with the user, action and request that made it. See [Models](models#the-audit-log) |
| `users` | Sign-in, and each user's role |
| `refresh_tokens` | Sign-in sessions. Deleted with their user, and every night once expired |

## Transactions

`insertRecord`, `updateRecord`, `deleteRecord` and `deleteRecords` already run in a transaction with their audit row. If you need several changes to succeed or fail together in a custom method, use `this.db.transaction(...)` inside `runQuery`:

```js
await this.runQuery(() =>
  this.db.transaction(async (tx) => {
    await tx.update(invoices).set({ status: "paid" }).where(eq(invoices.id, invoiceId));
    await tx.insert(payments).values({ invoiceId, amountCents });
  }),
);
```

Changes made this way are not audited; prefer the storage methods where you can.
