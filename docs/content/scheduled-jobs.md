---
title: Scheduled jobs
summary: Jobs run on a timetable, each in its own worker thread. A job is a task file plus one entry in the schedule.
files: src/jobs/list.js, src/jobs/runJob.js, src/jobs/tasks/
---

## Turning the scheduler on

Jobs only run when this is set in the env file:

```env .env
SCHEDULER_ENABLED=true
```

It is off by default in development. **Set it to `true` in production**: outside development the server logs a warning at startup when it is off, because expired refresh tokens are then never deleted.

## 1. Write the task

Create a file in `src/jobs/tasks/`. It calls `runJob` once, with a name and a function:

```js src/jobs/tasks/sendInvoiceReminders.js
import { runJob } from "../runJob.js";
import { InvoiceModel } from "../../models/invoiceModel.js";
import { ReminderMailer } from "../../models/extensions/reminderMailer.js"; // your own mail model

await runJob("send-invoice-reminders", async ({ db, params, signal, log }) => {
  const afterDays = params.afterDays ?? 30; // a default, for when you run the task by hand
  const invoices = new InvoiceModel(db);
  const mailer = new ReminderMailer();

  const overdue = await invoices.findUnpaidOlderThan(daysAgo(afterDays));

  for (const invoice of overdue) {
    if (signal.aborted) return; // the scheduler asked the job to stop

    await mailer.sendReminder(invoice);
  }

  log(`Sent ${overdue.length} reminder(s).`);
});

function daysAgo(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}
```

The function receives:

| Name | What it is |
|---|---|
| `db` | A database connection for this job only. It is closed when the job ends |
| `params` | The `workerData` values from the job's entry in `list.js` |
| `signal` | Becomes `signal.aborted === true` when the job must stop (for example during a deploy). Check it between steps |
| `log` | `log(message, details?)`: writes to the [logger](logging), prefixed with the job's name and start time |

## 2. Schedule it

Add an entry to `jobList` in `src/jobs/list.js`:

```js src/jobs/list.js
export const jobList = [
  {
    name: "delete-expired-refresh-tokens",
    path: taskPath("deleteExpiredRefreshTokens.js"),
    cron: "30 2 * * *",
  },
  {
    name: "send-invoice-reminders",
    path: taskPath("sendInvoiceReminders.js"),
    cron: "0 8 * * 1-5", // Monday to Friday at 08:00
    worker: {
      workerData: { afterDays: 30 }, // arrives as params.afterDays
    },
  },
];
```

Times are in `APP_TIMEZONE` (South African time by default).

## Cron in one table

A cron schedule has five parts: minute, hour, day of the month, month, day of the week.

| Schedule | Runs |
|---|---|
| `0 8 * * 1-5` | Monday to Friday at 08:00 |
| `30 2 * * *` | Every day at 02:30 |
| `*/15 * * * *` | Every 15 minutes |
| `0 * * * *` | At the start of every hour |
| `0 6 1 * *` | On the 1st of every month at 06:00 |
| `0 18 * * 5` | Every Friday at 18:00 |

## Run a task once by hand

A task file also runs on its own, without the scheduler. Useful while you build it:

```bash
node --env-file=.env.development src/jobs/tasks/sendInvoiceReminders.js
```

`params` is then empty, which is why the example gives `afterDays` a default.

## Who a job's changes are recorded against

`runJob` runs every task as the jobs user, so you never pass a user to a model. Every change the task makes is recorded in `event_log` with:

| Column | Value |
|---|---|
| `user_id` | `0`, which is `JOBS_USER_ID` in `src/constants/systemUsers.js` |
| `action` | `job:` and the name given to `runJob`, for example `job:send-invoice-reminders` |
| `request_id` | `NULL` (there is no request) |

`0` is never the id of a real user, because MySQL numbers rows from 1. To record jobs as a real account instead, create a user without a password (it cannot sign in) and put its id in `JOBS_USER_ID`. Do not use `1`: the first user in a new database gets that id.

This also applies when you run a task file by hand.

## The built-in job

`delete-expired-refresh-tokens` (`src/jobs/tasks/deleteExpiredRefreshTokens.js`) runs every night at 02:30. It deletes refresh tokens that have expired, in batches of 1 000, and records each deletion in the audit log as `job:delete-expired-refresh-tokens`. Keep it in every project.

## Good to know

- **A failing job does not stop the server.** The error is logged as `[Scheduler] Job "name" failed`, and the job runs again at its next time.
- **A job is stopped after 5 minutes** unless its entry sets a longer `closeWorkerAfterMs`, for example `closeWorkerAfterMs: 30 * 60_000` for 30 minutes.
- **Write jobs so they can safely run twice.** A job that is interrupted is not resumed; it simply runs again next time.
- **Each running job has its own connection pool,** with the same `DB_CONNECTION_LIMIT` and `DB_QUERY_TIMEOUT_SECONDS` as the server. A job whose query needs longer than the limit fails with `DatabaseTimeoutError`; split the work into smaller batches, as the built-in job does.
- **Every running server runs every job.** With two servers, each job runs twice, which matters for anything that sends emails or messages.
