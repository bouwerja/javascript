---
title: Logging
summary: Use logger instead of console. In development it prints to the console; everywhere else it writes to files in LOG_DIR and prints nothing. Every request a controller handles is also recorded in a separate controller log.
files: src/utils/logger.js, src/utils/holdStartupOutput.js, src/controllers/baseController.js
---

## Using the logger

```js
import { logger } from "../utils/logger.js";

logger.debug("[Invoices] Recalculating totals");
logger.info("[Invoices] Invoice sent", { invoiceId: invoice.id });
logger.warn("[Invoices] Customer has no email address", { invoiceId: invoice.id });
logger.error("[Invoices] The mail service failed", err);
```

- The first argument is the message. Start it with the area in square brackets, so log lines are easy to filter.
- The second argument is optional: an object, or an error. Errors are logged with their stack, code and cause.

Adjust the `../` in the import to where your file is: from `src/models/` or `src/controllers/` it is `../utils/logger.js`, from `src/jobs/tasks/` it is `../../utils/logger.js`.

## Which level

| Level | Use it for | Example |
|---|---|---|
| `debug` | Detail that only helps while developing | The SQL the mock database prints |
| `info` | Normal events worth recording | Server started, job finished, invoice sent |
| `warn` | Something unusual that did not stop the work | A setting is off, a retry was needed |
| `error` | Something failed | A request failed with a 500, a job failed |

## Where logs go

| `NODE_ENV` | Console | Files in `LOG_DIR` |
|---|---|---|
| `development` | Everything, readable, with full details | Nothing |
| Anything else | **Nothing** | Everything, one file per day |

In production the logger also catches `console.log` calls from any code or package, and Node's own warnings, and writes them to the files instead. Nothing reaches the console.

```text Development console
2026/12/21, 10:15:02 INFO  [Invoices] Invoice sent { invoiceId: 42 }
```

```json LOG_DIR/2026-12-21.log
{"time":"2026-12-21T08:15:02.120Z","level":"info","message":"[Invoices] Invoice sent","details":{"invoiceId":42},"pid":4120}
```

## The controller log

Every request a controller handles is recorded by `BaseController`, in its own file next to the main log. Controllers need no code for this.

| | Development | Everywhere else |
|---|---|---|
| Main log | Console | `LOG_DIR/2026-12-21.log` |
| Controller log | Console, one line per request | `LOG_DIR/controller-2026-12-21.log` |

Each request is one JSON line:

```json LOG_DIR/controller-2026-12-21.log
{"time":"2026-12-21T08:15:02.120Z","level":"info","message":"GET /api/v1/invoices/42 -> 200 in 12.3 ms (invoices.getById, user 7)","requestId":"3f2a6c1e-7d4b-4f8e-9a51-0c6e2b9d1f30","method":"GET","path":"/api/v1/invoices/42","status":200,"durationMs":12.3,"action":"invoices.getById","user":{"id":7,"roleId":2},"ip":"10.0.4.17","pid":4120}
```

| Field | Meaning |
|---|---|
| `time` | When the response was sent (UTC) |
| `level` | `info` for success, `warn` for a client error (4xx), `error` for a server error (5xx) or a client that went away |
| `requestId` | Also sent to the client in the `X-Request-Id` header |
| `method`, `path` | The request. The query string is left out, because it can hold personal details such as search terms |
| `status`, `durationMs` | The response's status code and how long it took |
| `action` | The controller and handler, for example `invoices.getById` |
| `user` | `{ id, roleId }` of the caller, or `null` when nobody is signed in. Sign-in, refresh and sign-out record the user they acted for |
| `ip` | The caller's IP address (set `TRUST_PROXY` behind a proxy, or this is the proxy's address) |
| `error` | For a failure: the error's name, and for a client error its message. A server error's details are in the main log only |
| `aborted` | `true` if the client went away before the response was complete |

In development the same request is printed as:

```text Development console
2026/12/21, 10:15:02 INFO  [Request] GET /api/v1/invoices/42 -> 200 in 12.3 ms (invoices.getById, user 7)
```

### Tracing a user or a request

```bash
cd /home/ec2-user/logs/my-api

# Everything user 7 did on 21 December, in order
jq -c 'select(.user.id == 7) | [.time, .method, .path, .status]' controller-2026-12-21.log

# What happened between 14:00 and 14:05 (times are UTC: 16:00 to 16:05 South African time)
jq -c 'select(.time >= "2026-12-21T14:00" and .time < "2026-12-21T14:05")' controller-2026-12-21.log

# Every failed request
jq -c 'select(.status >= 400) | [.time, .user.id, .action, .status, .error.name]' controller-2026-12-21.log

# A request a user reported, by the X-Request-Id they were given, in both logs
grep 3f2a6c1e-7d4b-4f8e-9a51-0c6e2b9d1f30 controller-2026-12-21.log 2026-12-21.log
```

A server error (500) appears in both files: one line in the controller log, and the full error in the main log as `[ErrorHandler] POST /api/v1/invoices -> 500 (request 3f2a6c1e-...)`.

The same id is stored with every change the request made, in `event_log.request_id`, together with the user (`user_id`) and the controller function (`action`). The controller log says what was asked for; `event_log` says which records changed:

```sql
SELECT event_date, operation_type, table_name, primary_key_id, change_data
FROM event_log
WHERE request_id = '3f2a6c1e-7d4b-4f8e-9a51-0c6e2b9d1f30';
```

See [Models](models#who-made-the-change).

### What is not in the controller log

Only requests that reach a controller are recorded. These are refused before that, so they are not:

- requests without a valid token (`401` from authentication);
- requests over the rate limit (`429`), including too many sign-in attempts;
- unknown URLs (`404`), `/health` and these docs.

## LOG_DIR

- It is required, even in development. The server refuses to start without it.
- It must be a full path **outside** the project folder, such as `/home/ec2-user/logs/my-api`. A deployment replaces the project folder, which would take the logs with it.
- It is created if it does not exist.
- Files are named by the date in `APP_TIMEZONE`, for example `2026-12-21.log` and `controller-2026-12-21.log`, and are never deleted by the app. Clean up old ones with a scheduled task on the server.

## Reading the log files

Each line is one JSON object, so they are easy to search.

```bash
# Errors from today
grep '"level":"error"' /home/ec2-user/logs/my-api/2026-12-21.log

# The same, readable, with jq
jq 'select(.level == "error")' /home/ec2-user/logs/my-api/2026-12-21.log

# Follow new lines as they arrive
tail -f /home/ec2-user/logs/my-api/2026-12-21.log
```

## What not to log

- Passwords, tokens, API keys or anything from the `Authorization` header.
- ID numbers, bank details or other personal information you do not need. Log an id (`{ userId: 7 }`) rather than the person's details.

> [!NOTE]
> Failed database queries are logged with their SQL values, which can include names and email addresses. Treat `LOG_DIR` as personal information: restrict who can read it.

## In tests

In tests the logger keeps entries in memory and prints nothing. To check that something was logged, or to keep expected errors quiet, mock it:

```js
import { logger } from "../../../src/utils/logger.js";

test("a failed payment is logged", async (t) => {
  const logError = t.mock.method(logger, "error", () => {});

  // ... do the thing that fails ...

  assert.equal(logError.mock.callCount(), 1);
});
```

## When the server cannot start

The reason is logged like everything else. The one exception: if `LOG_DIR` itself is missing or unusable outside development, there is nowhere to write, so the reason is printed as a single line on the error output.
