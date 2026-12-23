---
title: Health checks
summary: GET /health tests every part of the application and answers 200 only when all of them work. Anything less is a 503 that says what is wrong.
files: src/health/index.js, src/health/checks.js
---

## Calling it

```bash
curl -s {{baseUrl}}/health | jq
```

- It lives at the root, `/health`, not under `{{apiPrefix}}`, so it never moves when the API version changes.
- It needs no token and is not rate limited.
- **`200` with `"healthy": true` only when every check passes.** Any failure gives `503` with `"healthy": false`, and the failed checks are listed in `failed`.

> [!NOTE]
> In development with the mock database (`DB_MODE=mock`), `/health` answers `503`: the database check fails because nothing can be stored. That is correct. Point `.env.development` at a real database to see it pass.

## The response

```json
{
  "healthy": true,
  "status": "pass",
  "failed": [],
  "checkedAt": "2026-12-21T08:00:00.000Z",
  "durationMs": 14.2,
  "application": {
    "name": "{{projectName}}",
    "version": "1.0.0",
    "environment": "production",
    "host": "ip-10-0-1-23",
    "pid": 4120,
    "node": "v24.11.0",
    "platform": "linux x64",
    "startedAt": "2026-12-20T06:12:09.000Z",
    "uptimeSeconds": 92511,
    "timezone": "Africa/Johannesburg"
  },
  "checks": {
    "database": {
      "status": "pass",
      "message": "Connected to MySQL 8.0.40; a query took 1.6 ms.",
      "durationMs": 4.1,
      "details": {
        "serverVersion": "8.0.40",
        "name": "app_db",
        "roundTripMs": 1.6,
        "connectionPool": { "connectionLimit": 10, "queueLimit": 100, "open": 3, "idle": 2, "inUse": 1, "waiting": 0 },
        "queryLimits": { "clientTimeoutMs": 30000, "maxExecutionTimeMs": 30000, "lockWaitTimeoutSeconds": 30, "appliedOnServer": true }
      }
    },
    "schema": {
      "status": "pass",
      "message": "All 3 tables and 23 columns the code uses exist.",
      "durationMs": 2.3,
      "details": { "missingTables": [], "missingColumns": [], "tables": [] }
    }
  }
}
```

The example shows two of the nine checks. Every check has the same four fields:

| Field | Meaning |
|---|---|
| `status` | `pass`, `fail` or `skip` (see below) |
| `message` | One sentence for a person: what works, or what is wrong and what to do |
| `durationMs` | How long the check took |
| `details` | Everything the check found out, for diagnosis |

## What is checked

| Check | Fails when | Details include |
|---|---|---|
| `server` | The server is shutting down | Whether it is listening and shutting down |
| `configuration` | `AUTH_DEV_BYPASS` is on outside development | Every setting that is not a secret |
| `database` | `DB_MODE=mock`, or MySQL does not answer within 2 seconds | MySQL version, database name, round trip, connection pool counts, MySQL's own query limits |
| `schema` | A table or column the code uses does not exist, which means a migration was not applied | Each table, and the missing tables and columns |
| `authentication` | An access token cannot be signed and checked | Algorithm, issuer, audience, token lifetimes |
| `logging` | `LOG_DIR` cannot be written to, log entries are being lost (from either log), or its disk is more than 99% full | Today's main and controller log files, free disk space, write failures since startup |
| `scheduler` | `SCHEDULER_ENABLED=true` but the scheduler is not running | Every job: its schedule, and when it last ran and how it went |
| `memory` | The JavaScript heap is more than 90% full | Heap, process and system memory |
| `eventLoop` | Since the last check, 1% of samples waited more than a second (something blocked the server) | Average, median, 99th percentile and longest wait |

The report never contains secrets: not `JWT_SECRET`, `DB_USER`, `DB_PASSWORD` or the values of `API_TOKENS`.

## Pass, fail and skip

- **pass**: this part works.
- **fail**: this part does not work. One failure makes the whole report unhealthy.
- **skip**: this part is not in use, or could not be tested because a check it depends on failed. Skips do not make the report unhealthy. For example, `schema` is skipped when `database` fails.

## What is reported but does not fail

Each of these is visible in the report, but a server should not be taken out of service for it:

| Situation | Where it shows | Why it does not fail |
|---|---|---|
| The scheduler is off (`SCHEDULER_ENABLED` is not `true`) | `scheduler` is `skip` | Turning it off can be deliberate, for example when only one of two servers runs jobs |
| A job's last run failed | `scheduler.message` and the job's `lastResult` and `lastError` | It is history, not the current state. The job runs again at its next time, and failing `/health` would take the server out of the load balancer until then |
| MySQL refused the server-side query limits | `database.details.queryLimits.appliedOnServer` is `false` | The API's own query timeout still applies |
| Requests are waiting for a database connection | `database.details.connectionPool.waiting` | A busy moment is not a fault; those requests get their own 503 if the queue fills |

## Speed and load

- Each check has 3 seconds (`HEALTH_CHECK_TIMEOUT_MS` in `src/health/index.js`); a check that takes longer fails. So a report always arrives within about 3 seconds, even when the database hangs.
- A report is reused for 2 seconds (`HEALTH_CACHE_MS`), and requests that arrive together share one run. A flood of `/health` requests therefore costs the database at most one set of queries every 2 seconds.
- The limits for memory, the event loop and disk space are in `HEALTH_LIMITS` in `src/health/checks.js`.

## In the logs

- **At startup** the server runs the checks once and logs `[Health] All checks pass.`, or `[Health] Unhealthy: database, schema.` with the reasons. The server starts either way.
- **After that**, a line is written only when the result changes, so a monitor polling every few seconds does not fill the log.

## Who may see it

> [!WARNING]
> The report shows the server's host name, the database host and name, software versions, file paths and job errors. None of these are secrets, but together they help an attacker. Allow only your own network and monitoring to reach `/health`. [nginx and health checks](nginx) shows how.

## Adding a check

1. Write the check in `src/health/checks.js`. It receives the context and returns `pass(...)`, `fail(...)` or `skip(...)`:

```js src/health/checks.js
export async function checkMailService({ mailer }) {
  try {
    await mailer.ping();
    return pass("The mail service answers.");
  } catch (err) {
    return fail(`The mail service does not answer: ${err.message}`);
  }
}
```

2. In `src/health/index.js`, add what it needs (here `mailer`) to the `context`, and add the check to the list in `runChecks()`.
3. Add tests to `tests/framework/health.test.js`: one where it passes and one where it fails.

Only make a check fail when the API really cannot do its job without that part. Everything else belongs in `details`.
