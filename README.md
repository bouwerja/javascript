# Express API Framework

A reusable starting point for Node.js APIs, built with **Express 5**, **Drizzle ORM (MySQL)** and **Bree** for scheduled jobs. It provides a fixed project structure, audited data models, consistent error handling, and a test harness that needs no database, no `.env` file and no network access.

**Developer guide:** run `npm run dev` and open <http://localhost:3000/documentation> for step-by-step explanations and examples of every feature. The guide is in `docs/` and is only served in development.

---

## Contents

- [What is included](#what-is-included)
- [Requirements](#requirements)
- [Starting a new project](#starting-a-new-project)
- [Project structure](#project-structure)
- [How a request is handled](#how-a-request-is-handled)
- [Conventions](#conventions)
- [Health check](#health-check)
- [Logging](#logging)
- [Signing in (JWT)](#signing-in-jwt)
- [Adding a resource](#adding-a-resource)
- [Adding a scheduled job](#adding-a-scheduled-job)
- [Configuration](#configuration)
- [Database and migrations](#database-and-migrations)
- [Testing](#testing)
- [Deployment](#deployment)
- [Licence](#licence)

---

## What is included

| Area | What you get |
|---|---|
| HTTP | Express 5 with Helmet, CORS and a 100 kB JSON body limit; every API route rate limited and authenticated |
| Health | `GET /health` tests every part of the application (server, settings, database, migrations, sign-in, logging, scheduler, memory, event loop) and answers `200` only when all of them work, `503` with the reasons otherwise |
| Logging | One logger: the console in development; in every other environment, nothing on the console and daily JSON files in `LOG_DIR`, outside the application folder |
| Errors | `AppError` classes that map to HTTP status codes; one error handler that never leaks internal details |
| Data | `BaseModel` with find, insert, update and delete, each audited to an `event_log` table in the same transaction, with the user, controller function or job, and request id that made the change |
| Authentication | Email and password sign-in with short-lived JWT access tokens (via `jose`) and single-use refresh tokens, deleted every night once expired; static API tokens for machine callers; a development bypass that is refused in production |
| Roles | Every user has one role id; each controller function has a list of allowed roles in `src/constants/access.js`, checked on every request |
| Jobs | Bree scheduler; each job runs in its own worker thread with its own connection pool and cancellation support |
| Development | A mock database mode that prints every select, insert, update and delete, with its values, instead of running it, so the API starts without MySQL |
| Tests | Node's built-in test runner with in-memory models that enforce the real schema rules |
| Documentation | A developer guide at `/documentation`, served in development only, with search and examples for every feature |
| Deployment | PM2 process file and a post-deployment script for Linux servers |

## Requirements

- Node.js 22.9 or later (24 recommended; see `.nvmrc`)
- MySQL 8 for staging and production (development and tests run without a database)
- PM2 on the server, if you use the included deployment script

## Starting a new project

1. Create a repository from this one. On GitHub, mark this repository as a **Template repository** (Settings → General) and use **Use this template**; otherwise clone it and remove the `.git` folder.
2. In `package.json`, set `name`, `description`, `author` and, if needed, `repository`. The name is also used as the PM2 process name and the deployment folder.
3. Complete the copyright line at the end of `LICENSE`, or replace the licence.
4. Create your local env file and install dependencies:

   ```bash
   cp .env.example .env.development
   npm install
   ```

   Set `JWT_SECRET` in `.env.development`. The server refuses to start without it:

   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```

   Set `LOG_DIR` too, to a folder outside the project, for example `C:\logs\my-api` or `/home/<you>/logs/my-api`. The server refuses to start without it, even in development (see [Logging](#logging)).

5. Start the API and run the tests:

   ```bash
   npm run dev     # http://localhost:3000/health
   npm test
   ```

   The developer guide is then at http://localhost:3000/documentation.

6. Create the first admin user (see [Creating the first admin](#creating-the-first-admin)).

## Project structure

```
.
├── src/
│   ├── server.js              Entry point: config, database check, HTTP server, scheduler, graceful shutdown
│   ├── app.js                 Builds the Express app (no side effects; used by tests too)
│   ├── config.js              Every server setting, read from environment variables
│   ├── register.js            Model registry: which models the routes receive
│   ├── errors.js              AppError and its subclasses (400, 401, 403, 404, 409, 502)
│   ├── constants/             Roles, access lists and other shared constants
│   ├── controllers/           Request handling: BaseController (reading, responding, request log) and one class per resource
│   ├── db/
│   │   ├── index.js           Connection pool, Drizzle instance and schema registry
│   │   ├── mockPool.js        DB_MODE=mock: logs SQL instead of running it
│   │   └── schema/            One Drizzle table definition per file (eventLog.js is required)
│   ├── health/                GET /health: every check and the report (see the guide's "Health checks")
│   ├── jobs/
│   │   ├── index.js           Starts and stops the Bree scheduler
│   │   ├── list.js            The schedule: which task runs when
│   │   ├── runJob.js          Wrapper every task uses (db, params, cancellation, logging, the jobs user)
│   │   └── tasks/             One file per scheduled task (deleteExpiredRefreshTokens.js runs nightly)
│   ├── middleware/            Authentication, role checks, rate limiting and the error handler
│   ├── models/
│   │   ├── baseModel.js       Audited storage methods every model inherits
│   │   └── extensions/        Models that wrap external services or combine other models
│   ├── routes/
│   │   ├── index.js           API router: public routes, authentication, resource mounts
│   │   └── <name>Routes.js    One router per resource
│   └── utils/                 Shared helpers: logger, audit context, passwords, tokens (JWT), time formatting, input validation
├── tests/
│   ├── README.md              How to write and run tests
│   ├── helpers/               In-memory models, test server, builders, HTTP mocks
│   ├── _template/             Starting points for new test files
│   ├── framework/             Tests for the framework itself (config, sign-in, roles, rate limiting, errors, BaseModel)
│   ├── example/               Tests for the example user resource
│   └── scripts.js             Scratch pad for one-off scripts (npm run scripting)
├── docs/                      Developer guide, served at /documentation in development only
├── setup/post_script.sh       Post-deployment script (archive, deploy, install, PM2)
├── drizzle.config.js          drizzle-kit configuration (migrations)
├── ecosystem.config.cjs       PM2 process file
├── .env.example               Every environment variable, with safe placeholder values
└── package.json
```

## How a request is handled

```
server.js ─► app.js ─► routes/index.js ─► <name>Routes.js ─► role check ─► controller ─► model ─► database
               │            │                                   │                │            │
               ├─ /health   ├─ rate limit (every API route)     │                │            └─ audits every write
               │  (report)  │                                   │                └─ throws AppError on failure
               │            ├─ /auth/* (public: sign-in)        │
               │            └─ authenticate (everything else)   └─ 403 if the role is not on the
               │                                                   function's list in access.js
               └─ 404 for unknown routes ─► errorHandler ─► JSON error response
```

Every response uses one of two shapes:

```json
{ "success": true, "code": 200, "data": { "id": 1, "name": "Example" } }
{ "success": false, "code": 404, "error": { "message": "User not found" } }
```

`code` always repeats the HTTP status of the response (`201` after creating something, `400`, `401`, `403`, `404`, `409`, `429`, `500` or `503` for errors); it is never a database error code. `204` responses have no body. `this.ok()` and `this.created()` in `BaseController`, and the error handler, build these shapes. In development, error responses also include `error.stack`.

## Conventions

### Models (`src/models/`)

- Extend `BaseModel`, default the table and name the resource in the constructor: `constructor(db, table = invoices) { super(db, table, { resourceName: "Invoice" }); }`. The name is used in "Invoice not found".
- Override `toRecord(row)` to list exactly which fields leave the model.
- Keep data rules (trimming, lower-casing, allowed values) in module-private helpers and throw `ValidationError` when input is invalid.
- Write through `insertRecord`, `updateRecord`, `deleteRecord` and `deleteRecords` so every change is audited. Pass `{ conflictMessage }` to control the 409 message on duplicate keys.
- Never pass a user to a model to record who made a change. The audit row gets it from the audit context (see [The audit log](#the-audit-log)).
- Write custom reads against `this.db`, wrapped in `this.runQuery(() => ...)`, when `findById` and `findAll` are not enough (see `UserModel.findByEmail` and `search`). `runQuery` turns database failures into `ConflictError`, `DatabaseTimeoutError`, `DatabaseBusyError` or `DatabaseError`.
- Register a model in `src/register.js` if routes need it.

The storage methods never return `null`:

| Method | Returns | Throws |
|---|---|---|
| `findById(id)` | The record | `NotFoundError` if it does not exist |
| `findAll()` | The records (an empty array if there are none) | `DatabaseError` |
| `findOneBy({ email })` | The first record whose fields match | `NotFoundError` if none matches |
| `findAllBy({ roleId })` | The matching records (an empty array if none) | `DatabaseError` |
| `findRowsBy({ id })` | The matching raw rows, without `toRecord()`; for use inside models only | `DatabaseError` |
| `insertRecord(payload)` | The inserted record | `ConflictError` on a duplicate key, otherwise `DatabaseError` |
| `updateRecord(id, payload)` | The updated record | `NotFoundError`, `ConflictError` or `DatabaseError` |
| `updateRecordIf(id, { usedAt: null }, payload)` | `true` if the row still matched the criteria and was updated, `false` if not. The check is part of the `UPDATE`, so of two simultaneous calls exactly one gets `true` | `ConflictError` or `DatabaseError` |
| `updateRecordsBy({ userId }, payload)` | The number of rows updated, with one `UPDATE` in one transaction and one audit row each. Refuses empty criteria | `DatabaseError` |
| `deleteRecord(id)` | Nothing | `NotFoundError` or `DatabaseError` |
| `deleteRecords([id, ...])` | The number deleted; ids that do not exist are skipped. One transaction, one audit row per deleted row; pass at most a few thousand ids at a time | `DatabaseError` |

Follow the same rule in your own model methods: when something is missing, throw `NotFoundError` rather than returning `null`.

List fields that must never appear in the audit log in `sensitiveFields`, for example `super(db, table, { resourceName: "User", sensitiveFields: ["passwordHash"] })`. The audit log then shows `"[REDACTED]"` for them, so it still records that they changed.

#### The audit log

Each `event_log` row records what changed (`db_schema`, `table_name`, `operation_type`, `primary_key_id`, `change_data`) and who changed it:

| Column | Request from a signed-in user | Static API token | Scheduled job | Script or other code |
|---|---|---|---|---|
| `user_id` | The user's id | `NULL` | `0` (`JOBS_USER_ID`) | `NULL` |
| `action` | `invoices.create` | `invoices.create` | `job:<name>` | `NULL` |
| `request_id` | The `X-Request-Id` | The `X-Request-Id` | `NULL` | `NULL` |

No model method takes a user. `BaseController` runs every handler inside an audit context (`src/utils/auditContext.js`, built on Node's `AsyncLocalStorage`), and `runJob()` runs every task inside one as `JOBS_USER_ID`. `BaseModel` reads the context when it writes the audit row. The context follows each request through every `await`, so requests running at the same time never mix. Sign-in routes have no signed-in user, so they record the user as soon as it is known: `login` calls `this.identify(res, user)` before it stores the refresh token, and `RefreshTokenModel` records the token's user as soon as a token matches.

`JOBS_USER_ID` (`src/constants/systemUsers.js`) is `0` because MySQL never gives 0 to a row it numbers itself, so a job's change can never be mistaken for a person's. Indexes on `(user_id, event_date)` and `request_id` keep "what did user 7 change on this day" and "what did this request change" fast.

### Controllers (`src/controllers/`)

Every controller is a class that extends `BaseController` (`src/controllers/baseController.js`):

```js
export class InvoiceController extends BaseController {
  constructor({ invoiceModel } = {}) {
    super("invoices", { invoiceModel }); // its name (as in access.js), then what it needs
  }

  async getById(req, res) {
    this.ok(res, await this.invoiceModel.findById(this.id(req, "invoice")));
  }
}
```

- Read requests with the base methods: `this.body(req, fields)` (only the named fields), `this.query(req, fields)`, `this.id(req, label)`, `this.currentUser(req)` and `this.requireText(values, fields, message)`.
- Respond with `this.ok(res, data)`, `this.created(res, data)` or `this.noContent(res)`. For failures, throw an error from `src/errors.js`; Express 5 forwards it to the error handler.
- Every public method is a request handler and needs an access list; put helpers in `#private` methods.
- Do not check model results for `null`: models throw `NotFoundError` themselves.
- `BaseController` records every request it handles in the controller log (method, path, status, time taken, user, IP address) and sends the request id in an `X-Request-Id` header. It also sets the audit context, so every change the request makes is recorded in `event_log` with the user, the controller function and the request id. Public routes such as sign-in call `this.identify(res, user)` as soon as they know the user, before any change. See [Logging](#logging) and [The audit log](#the-audit-log).
- In controller tests, create the class with an in-memory model and call its methods directly: `new UserController({ userModel })`.

### Routes (`src/routes/`)

- One file per resource that returns a `Router`, mounted in `src/routes/index.js`.
- Routes mounted after `router.use(authenticate)` require authentication; put public routes above it.

### Errors (`src/errors.js`)

Every error the framework throws is one of these classes. Do not return `null` to signal a problem, and do not throw a plain `Error`: pick the matching class, or add a new one to `src/errors.js`.

Client errors: the message is sent to the client.

| Class | Status | Use it when |
|---|---|---|
| `ValidationError` | 400 | Input is missing or invalid |
| `UnauthorizedError` | 401 | No valid credentials |
| `ForbiddenError` | 403 | Authenticated, but not allowed |
| `NotFoundError` | 404 | The record or route does not exist (`new NotFoundError("Invoice")` → "Invoice not found") |
| `ConflictError` | 409 | A unique value already exists |
| `TooManyRequestsError` | 429 | A client is over the rate limit (thrown by the rate limiter) |

Server errors: the details are logged, and the client only receives "Internal Server Error", except for the two 503 errors below, whose fixed messages tell the client to try again.

| Class | Status | Use it when |
|---|---|---|
| `ConfigurationError` | 500 | An env file setting is missing or invalid (the server refuses to start) |
| `MissingDependencyError` | 500 | A factory or constructor is called without something it needs (`new MissingDependencyError("db", "createModels")` → "[createModels] db is required.") |
| `InvalidArgumentError` | 500 | A function is called with an argument it cannot use |
| `AbstractClassError` | 500 | An abstract class such as `BaseModel` is created directly |
| `DatabaseError` | 500 | A query fails for a reason other than a duplicate key or a time limit; `code` holds the MySQL error code |
| `DatabaseBusyError` | 503 | Every database connection is in use and the waiting queue (`DB_QUEUE_LIMIT`) is full. The client sees "The service is busy. Please try again in a moment." |
| `DatabaseTimeoutError` | 503 | A query ran longer than `DB_QUERY_TIMEOUT_SECONDS`. The client sees "The request took too long. Please try again later." |
| `UnsupportedOperationError` | 500 | Something is not supported in this context, such as a custom query on an in-memory test model |
| `ResponseError` | 502 | An external service returned an unexpected response |

Any error that is not one of these is also treated as a 500.

### Authentication (`src/middleware/auth.js`)

Every route after `router.use(authenticate)` needs an `Authorization: Bearer <token>` header. The middleware passes the token to each verifier in turn, and the first one that accepts it sets `req.user`:

1. **Static API tokens** (`API_TOKENS`), for machine callers. They get the Service role.
2. **JWT access tokens** from `POST /auth/login` (see [Signing in (JWT)](#signing-in-jwt)). The user is loaded from the database on every request.

If no verifier accepts the token, the response is 401. To add another kind of token (for example from an identity provider), write a verifier that returns the user, including its `roleId`, or throws `UnauthorizedError`, and add it to the list in `src/app.js`.

`AUTH_DEV_BYPASS=true` lets local requests without a token act as an admin "Dev User". The server refuses to start if it is enabled with `NODE_ENV=production`.

### Roles and access (`src/constants/roles.js`, `src/constants/access.js`)

Every user has one main role, stored as an id in `users.role_id`. The ids are defined once, in `src/constants/roles.js`:

```js
export const ROLES = Object.freeze({
  ADMIN: 1,
  USER: 2,
  SERVICE: 3, // API tokens and other system callers
});
```

Each controller function has a list of the roles allowed to call it, in `src/constants/access.js`:

```js
export const ACCESS = Object.freeze({
  users: Object.freeze({
    list: Object.freeze([ROLES.ADMIN]),
    getById: Object.freeze([ROLES.ADMIN, ROLES.USER]),
    create: Object.freeze([ROLES.ADMIN, ROLES.SERVICE]),
  }),
});
```

The routes file applies the list with `protect()`, which puts a role check in front of every handler of the controller and returns the handlers for the router:

```js
const users = protect(new UserController({ userModel: models.user }), ACCESS.users);
router.get("/", users.list);
```

Public routes (above `authenticate`, such as `/auth`) use `controller.handlers()` instead: the same handlers with the request log, without a role check.

On each request, after authentication:

- if `req.user.roleId` is on the function's list, the function runs;
- if not, the response is `403 Forbidden` ("You do not have permission to do this."), which does not reveal which roles are allowed.

The server refuses to start, with a `ConfigurationError`, if a protected controller has a function with no list or an empty list, a list holds an unknown role id, or `access.js` names a function the controller does not have. A new endpoint therefore cannot go live without its list. For a single route outside a controller, use `requireRole([ROLES.ADMIN], "name")` as middleware.

Rules to keep:

- **Never change or reuse a role id** once it is stored in the database. Give a new role the next unused number, then add it to the lists it needs.
- **Role checks belong at the API.** Models do not check roles, so scheduled jobs and scripts can still use them.
- **Roles decide which functions someone may call, not which records.** A rule such as "a user may only view their own record" needs its own check in the controller or model.

### Rate limiting (`src/middleware/rateLimit.js`)

Each client, identified by IP address, may make `RATE_LIMIT_MAX` requests every `RATE_LIMIT_WINDOW_SECONDS`. Both settings live in the env file. The limit applies to every route under `API_PREFIX` (not to `/health`) and runs before authentication, so failed token guesses count towards it.

- Every limited response carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` headers.
- A client over the limit receives `429 Too Many Requests` with a `Retry-After` header, in seconds.
- Behind a load balancer or reverse proxy, set `TRUST_PROXY=1` (or the number of proxies). Otherwise every request appears to come from the proxy, and all clients share one limit.
- Only set `TRUST_PROXY` when a proxy is really in front of the app: clients can forge the `X-Forwarded-For` header the proxy setting relies on.
- `POST /auth/login` also has its own stricter limit, `LOGIN_RATE_LIMIT_MAX` attempts per `LOGIN_RATE_LIMIT_WINDOW_SECONDS` (default 10 per 15 minutes). It is counted per IP address *and* email, so people sharing an office IP address do not use up each other's attempts.
- Failed sign-ins to one account are also slowed, from every IP address: see `LOGIN_SLOWDOWN_*` under [How it protects users](#how-it-protects-users).
- Counts are kept in memory, so they reset when the app restarts, and each process counts separately. This suits the single PM2 process in `ecosystem.config.cjs`. If you run several processes or servers, move the counts to a shared store such as Redis.

### Logging (`src/utils/logger.js`)

Use `logger` instead of `console` everywhere in `src/`:

```js
import { logger } from "../utils/logger.js";

logger.debug("[Orders] Recalculating totals");
logger.info("[Orders] Order created", { orderId: order.id });
logger.warn("[Orders] Stock is low", { productId });
logger.error("[Orders] Payment provider failed", err);
```

The second argument is optional and can be an error or any value; errors are logged with their stack, code and cause. See [Logging](#logging) for where the output goes.

### Constants and helpers

- `src/constants/` holds values shared across the app: the roles, the access lists and `JOBS_USER_ID` (the user scheduled jobs' changes are recorded against).
- `src/utils/time.js` formats dates in `APP_TIMEZONE` (default Africa/Johannesburg).

## Health check

`GET /health`, at the root (not under `API_PREFIX`), needs no token and is not rate limited. It answers `200` with `"healthy": true` only when every check passes, and `503` with `"healthy": false` otherwise, naming the failed checks and why.

| Check | Fails when |
|---|---|
| `server` | The server is shutting down |
| `configuration` | `AUTH_DEV_BYPASS` is on outside development |
| `database` | `DB_MODE=mock`, or MySQL does not answer within 2 seconds |
| `schema` | A table or column the code uses is missing (a migration was not applied) |
| `authentication` | Access tokens cannot be signed and checked |
| `logging` | `LOG_DIR` cannot be written, entries are being lost, or its disk is over 99% full |
| `scheduler` | `SCHEDULER_ENABLED=true` but the scheduler is not running (skipped when it is off) |
| `memory` | The JavaScript heap is over 90% full |
| `eventLoop` | Something blocked the server for over a second |

Each check also reports its details (versions, connection pool counts, job runs, memory, disk space). The report never contains secrets, but it does show internal details, so allow only your own network and monitoring to call it. The developer guide has a full description ("Health checks") and an nginx walkthrough ("nginx and health checks").

## Logging

Where logs go depends only on `NODE_ENV`:

| `NODE_ENV` | Console | `LOG_DIR` |
|---|---|---|
| `development` | Everything, readable and with full details | Nothing is written |
| anything else (`production`, `test`, ...) | Nothing | Everything: one file per day, for example `2026-12-21.log`, dated in `APP_TIMEZONE` |

- **`LOG_DIR` is required.** The server refuses to start if it is missing, is not an absolute path, or is inside the application folder. Deployments replace the application folder, so logs kept inside it would be lost or archived with the old version. The folder is created if it does not exist; the server refuses to start if it cannot be created or written to.
- **Files contain one JSON object per line:** `time` (ISO 8601, UTC), `level`, `message`, `details` (when given) and `pid`. Search them with `grep`, or with `jq`, for example `jq 'select(.level=="error")' 2026-12-21.log`.
- **Requests have their own file.** Every request a controller handles is recorded by `BaseController` in `controller-2026-12-21.log`, next to the main log (in development, as one console line): `requestId`, `method`, `path` (without the query string), `status`, `durationMs`, `action` (for example `users.getById`), `user` (`{ id, roleId }` or `null`), `ip`, and for failures the error's name (and a client error's message). To see everything user 7 did: `jq -c 'select(.user.id == 7)' controller-2026-12-21.log`. A 500's full error is in the main log, under the same request id, and the records the request changed are in `event_log` with the same `request_id` (see [The audit log](#the-audit-log)). Requests refused before reaching a controller (no valid token, over the rate limit, unknown URL) and `/health` are not in this file.
- **Nothing reaches the console outside development.** The logger also takes over `console.*` and Node's warnings, so output from dependencies and stray `console.log` calls goes to the log files, marked `[console]` and `[Process]`. Output printed while the application is still loading is held back until `LOG_DIR` has been read (`src/utils/holdStartupOutput.js`, which must stay the first import in `src/server.js`).
- **One exception:** if the server cannot start and has no usable `LOG_DIR` (for example, it is missing), it prints the reason as one line on stderr, since there is nowhere else to record it. The line contains the error message only. A process that crashes while Node is still loading the code, before any of the application runs (for example, a syntax error), is also reported on stderr by Node itself.
- **Scheduled jobs** log through the same logger; each worker thread sets up its own copy from the same settings.
- **Files are never deleted by the app.** Remove or archive old files with a scheduled task on the server (for example `find "$LOG_DIR" -name "*.log" -mtime +90 -delete`), in line with your organisation's records-retention policy.
- **Logs can contain personal information.** Errors from failed queries include the query's values (names, email addresses and so on). Restrict access to `LOG_DIR`, and include it in your POPIA records of where personal information is stored.
- `npm start` itself prints two lines before the app starts (npm's own banner); PM2, which runs Node directly, does not. In production, PM2's own log files therefore stay empty apart from that one stderr exception.

## Signing in (JWT)

Users sign in with their email and password and receive two tokens:

| Token | What it is | Lifetime | Use |
|---|---|---|---|
| Access token | A signed JWT (HS256) holding only the user's id | `JWT_ACCESS_TOKEN_MINUTES` (default 15) | Send on every request: `Authorization: Bearer <accessToken>` |
| Refresh token | A random single-use token; only its hash is stored | `JWT_REFRESH_TOKEN_DAYS` (default 7) | Exchange at `/auth/refresh` for a new pair before the access token expires |

### Endpoints

| Method and path | Needs a token | Body | Response |
|---|---|---|---|
| `POST /auth/login` | No | `{ email, password }` | 200 with the session (below), or 401 "Invalid email or password" |
| `POST /auth/refresh` | No | `{ refreshToken }` | 200 with a new session; the old refresh token stops working |
| `POST /auth/logout` | No | `{ refreshToken }` | 204; the refresh token stops working |
| `GET /account` | Yes (Admin, User) | | 200 with the signed-in user |
| `PUT /account/password` | Yes (Admin, User) | `{ currentPassword, newPassword }` | 204; every refresh token of the user stops working |

A session looks like this:

```json
{
  "success": true,
  "code": 200,
  "data": {
    "tokenType": "Bearer",
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "expiresIn": 900,
    "refreshToken": "42.Wk3s...",
    "refreshTokenExpiresAt": "2026-12-28T09:00:00.000Z",
    "user": { "id": 7, "name": "Alex", "email": "alex@example.com", "roleId": 2, "createdAt": "..." }
  }
}
```

### How it protects users

- **Passwords** are hashed with scrypt (`src/utils/passwords.js`), using settings from the OWASP Password Storage Cheat Sheet, and must be 12 to 128 characters. The hash never leaves `UserModel` and is hidden in the audit log.
- **Login** gives the same error, after the same amount of work, whether the email is unknown, has no password, or the password is wrong, so it does not reveal which emails have accounts.
- **Password guessing** is limited per IP address and email (`LOGIN_RATE_LIMIT_*`) and slowed per account from every address (`LOGIN_SLOWDOWN_*`): after 5 failures in a row, the account waits 1, 2, 4 ... seconds between attempts, up to 5 minutes, and gets `429` with `Retry-After` if it tries sooner. The account is never locked, and addresses it has signed in from in the last 30 days are not slowed, so an attacker cannot keep its owner out. Unknown emails are slowed the same way.
- **Access tokens** are checked for signature, algorithm, type, issuer (`JWT_ISSUER`), audience (`JWT_AUDIENCE`) and expiry. Because the user is loaded from the database on every request, a role change or a deleted user takes effect immediately.
- **Refresh tokens** work once. If one that was already exchanged is presented again, it was probably copied, so every session of that user is ended. A token is marked used with a conditional update (`WHERE used_at IS NULL AND revoked_at IS NULL`), so when two requests use the same token at the same moment, exactly one succeeds and both sessions are then ended: the replacement token is stored before the old one is claimed, so the revocation always catches it. A signed-out token is simply refused.
- **Expired refresh tokens are deleted** every night at 02:30 (`APP_TIMEZONE`) by the `delete-expired-refresh-tokens` job, whether they were used, revoked or neither. They can never be used again, so keeping them would only store who signed in and when. Each deletion is written to the audit log. The job needs `SCHEDULER_ENABLED=true`; outside development the server logs a warning at startup when it is off.
- **Changing a password** ends every session, with one `UPDATE` in one transaction, so either every session ends or none does. Access tokens already issued stay valid until they expire, which is why they are short-lived.

### Creating the first admin

`POST /users` needs an Admin or Service token, so create the first admin with `npm run scripting`. With `DB_MODE=mysql` in `.env.development`, add the `ROLES` import next to the other imports under `SCRIPTS GO DOWN HERE` in `tests/scripts.js`, and the `model.create(...)` call inside the `try` block (an `import` cannot go inside `try`). Run it once, then remove the call:

```js
import { ROLES } from "../src/constants/roles.js";

// inside the try block:
await model.create({
  name: "First Admin",
  email: "admin@example.com",
  password: "a-long-password-only-you-know",
  roleId: ROLES.ADMIN,
});
```

Admins can then create users through `POST /users`, with an optional initial `password`. A user without a password cannot sign in.

## Adding a resource

Use the example user resource as the pattern. For a resource called `invoice`:

| Step | File | What to do |
|---|---|---|
| 1 | `src/db/schema/invoices.js` | Define the table (copy `users.js`) |
| 2 | `src/db/index.js` | Import the schema file and spread it into `schema` |
| 3 | `src/models/invoiceModel.js` | Extend `BaseModel` with `resourceName: "Invoice"`, set `toRecord()` and the data rules (copy `userModel.js`) |
| 4 | `src/register.js` | Add `invoice: InvoiceModel` to `modelClasses` |
| 5 | `src/controllers/invoiceController.js` | Create `class InvoiceController extends BaseController`, with `super("invoices", { invoiceModel })` (copy `userController.js`) |
| 6 | `src/constants/access.js` | Add `invoices: { list: [...], getById: [...], ... }`, one list of roles per controller function |
| 7 | `src/routes/invoiceRoutes.js` | Return a `Router` for the resource, using the handlers from `protect(new InvoiceController({ invoiceModel: models.invoice }), ACCESS.invoices)` (copy `userRoutes.js`) |
| 8 | `src/routes/index.js` | Mount it: `router.use("/invoices", createInvoiceRoutes({ models }))` |
| 9 | `tests/helpers/builders.js` | Add `buildInvoice()`, following `buildUser()` |
| 10 | `tests/<your-name>/…` | Add model, controller and integration tests (start from `tests/_template/`), including a 403 test for a role that is not allowed |

Then run `npm run db:generate` and `npm run db:migrate` to create and apply the migration, and `npm test`. The test server picks up every model registered in `src/register.js`, so integration tests need no extra set-up.

## Adding a scheduled job

The framework includes one job, `delete-expired-refresh-tokens` (`src/jobs/tasks/deleteExpiredRefreshTokens.js`), which deletes expired refresh tokens every night. Keep it in every project. To add your own:

1. Create the task in `src/jobs/tasks/`, for example by copying `example.js`.
2. Add an entry for it to `jobList` in `src/jobs/list.js` (the comment there shows the format, including the cron schedule).

A task looks like this:

```js
import { runJob } from "../runJob.js";
import { ReportModel } from "../../models/reportModel.js";

await runJob("send-daily-report", async ({ db, params, signal, log }) => {
  const reports = new ReportModel(db);
  if (signal.aborted) return;
  await reports.sendDaily(params);
  log("Daily report sent.");
});
```

Jobs run only when `SCHEDULER_ENABLED=true`. Cron times use `APP_TIMEZONE`. Values in the job's `worker.workerData` (in `list.js`) arrive as `params`. Every change a task makes through a model is recorded in `event_log` as `user_id = 0` (`JOBS_USER_ID`) and `action = "job:<name>"`; pass no user to models.

## Configuration

All settings are environment variables. `.env.example` lists them with placeholder values.

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | (required) | `development`, `test` or `production` |
| `PORT` | `3000` | HTTP port |
| `API_PREFIX` | `/api/v1` | Path the API is mounted at |
| `CORS_ORIGIN` | empty | Comma-separated origins, `*` for any, or empty for none |
| `RATE_LIMIT_MAX` | `100` | Requests each client (IP address) may make per window; `0` turns rate limiting off |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | Length of the rate-limit window |
| `TRUST_PROXY` | `0` | Number of proxies in front of the app; set to `1` behind one load balancer or nginx |
| `LOG_DIR` | (required) | Absolute path of the log folder, outside the application folder. Written to outside development only (see [Logging](#logging)) |
| `APP_TIMEZONE` | `Africa/Johannesburg` | Time zone for logs, log file names and the scheduler |
| `APP_LOCALE` | `en-ZA` | Locale for formatted dates in logs |
| `AUTH_DEV_BYPASS` | `false` | Development-only authentication bypass |
| `API_TOKENS` | empty | Comma-separated static bearer tokens for machine callers (Service role) |
| `JWT_SECRET` | (required) | At least 32 random characters; signs access tokens. Different in every environment, never committed |
| `JWT_ISSUER` | `api` | Issuer name written into and checked on every access token |
| `JWT_AUDIENCE` | `api-clients` | Audience name written into and checked on every access token |
| `JWT_ACCESS_TOKEN_MINUTES` | `15` | Access token lifetime (1 to 1440) |
| `JWT_REFRESH_TOKEN_DAYS` | `7` | Refresh token lifetime (1 to 365) |
| `LOGIN_RATE_LIMIT_MAX` | `10` | Sign-in attempts per IP address and email per window; `0` turns it off |
| `LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `900` | Length of the sign-in rate-limit window |
| `LOGIN_SLOWDOWN_AFTER_FAILURES` | `5` | Failed sign-ins in a row an account may have, from any IP address, before its attempts are slowed |
| `LOGIN_SLOWDOWN_MAX_SECONDS` | `300` | Longest wait between attempts for a slowed account (1, 2, 4 ... seconds up to this); `0` turns the slowdown off |
| `SCHEDULER_ENABLED` | `false` | Run scheduled jobs, including the nightly deletion of expired refresh tokens. Set to `true` in production |
| `DB_MODE` | `mock` in development, otherwise `mysql` | `mock` logs SQL; `mysql` connects |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | local defaults | MySQL connection |
| `DB_CONNECTION_LIMIT` | `10` | Most connections the pool opens (1 to 1000). Each running scheduled job opens its own pool with the same limit |
| `DB_QUEUE_LIMIT` | `100` | Most requests that may wait for a free connection; one more gets `503` (`DatabaseBusyError`). `0` removes the limit |
| `DB_QUERY_TIMEOUT_SECONDS` | `30` | Longest a query may run (1 to 3600); a slower one fails with `503` (`DatabaseTimeoutError`). MySQL is also told to stop SELECTs and lock waits at this limit |

These are read by tools rather than the app:

| Variable | Read by | Purpose |
|---|---|---|
| `ENV_FILE` | `drizzle.config.js`, `ecosystem.config.cjs` | Path of the env file to load (default `.env`) |
| `APP_NAME` | `ecosystem.config.cjs`, `setup/post_script.sh` | PM2 process name and deployment folder (default: package name) |

`npm run dev` loads `.env.development`; `npm start` loads `.env`. Neither fails if the file is missing. The server then reports which setting is absent.

## Database and migrations

- Table definitions live in `src/db/schema/`, one file per table or group of related tables, and are registered in `src/db/index.js`.
- `event_log` (`src/db/schema/eventLog.js`) must exist in every database: `BaseModel` writes an audit row there for every change, with the user, action and request id that made it (see [The audit log](#the-audit-log)).
- `users` and `refresh_tokens` are needed for signing in. Refresh tokens are deleted with their user, and every night once they have expired; the index on `refresh_tokens.expires_at` keeps that deletion fast.
- Migrations are generated by drizzle-kit into `drizzle/`. Commit that folder.

```bash
npm run db:generate   # create a migration from schema changes
npm run db:migrate    # apply pending migrations
npm run db:push       # push the schema directly (development databases only)
npm run db:studio     # browse the database
```

drizzle-kit loads `ENV_FILE`, or `.env` if present, for the connection settings.

## Testing

```bash
npm test                  # everything
npm run test:watch        # re-run on save
npm run test:models       # all models/ folders
npm run test:controllers  # all controllers/ folders
npm run test:integration  # all integration/ folders
npm run test:framework    # the framework's own tests
npm run test:coverage     # with a coverage report for src/
```

Tests use real models with in-memory storage that enforces the schema's rules, and a real HTTP server on a random port. Each developer keeps their tests in `tests/<name>/`. See [tests/README.md](tests/README.md) for details.

### One-off scripts

`tests/scripts.js` is a scratch pad for trying out models and queries. Write your code under `SCRIPTS GO DOWN HERE` and run it with:

```bash
npm run scripting
```

It loads `.env.development` and uses the real database code, so set `DB_MODE=mysql` there to run against a database (with `mock`, queries are printed instead). It is not part of `npm test`.

## Deployment

The included setup targets a Linux server (for example Amazon Linux on EC2) with nvm and PM2.

1. Put the production env file on the server, outside the deployment folder if you prefer, for example `/home/ec2-user/env_files/<app-name>/.env`. Give it its own `JWT_SECRET`: changing the secret later signs everyone out. Set `LOG_DIR` to a folder outside the deployment folder, for example `/home/ec2-user/logs/<app-name>`, so the logs survive each deployment.
2. Deliver the build to a temporary folder on the server and run, from that folder:

   ```bash
   ENV_FILE=/home/ec2-user/env_files/<app-name>/.env bash setup/post_script.sh
   ```

The script archives the current version to `~/archive/<app-name>`, deploys to `~/<app-name>`, restores `.env` from the archive if the build has none, runs `npm ci`, and starts or reloads the process with PM2. Override `APP_NAME`, `DEPLOY_USER`, `DEST_DIR`, `ARCHIVE_DIR` or `NODE_VERSION` with environment variables where needed.

Set `SCHEDULER_ENABLED=true` in the production env file, so that expired refresh tokens are deleted every night.

After each deployment, check `curl -s http://127.0.0.1:3000/health` on the server. To put nginx in front of the API, see "nginx and health checks" in the developer guide.

If the server sits behind a load balancer or nginx, set `TRUST_PROXY=1` in the production env file so rate limiting sees each client's real IP address.

PM2 gives the app 12 seconds to stop, which is longer than the server's own 10-second graceful shutdown (it closes the HTTP server, stops the scheduler and ends the connection pool).

### The user resource

Signing in depends on `UserModel`, the `users` table and the refresh tokens, so keep them in every project and extend them as needed. The `/users` routes and `tests/example/` show each convention in working code; change them to suit the project, and keep the access lists in `src/constants/access.js` in step.

## Licence

Apache License 2.0. See [LICENSE](LICENSE).
