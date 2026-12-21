import { fileURLToPath } from "node:url";
import path from "node:path";

const TASKS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "tasks");
const taskPath = (file) => path.join(TASKS_DIR, file);

/**
 * Scheduled jobs (Bree). Each job runs in its own worker thread; see runJob.js.
 * Cron times are in APP_TIMEZONE.
 *
 * To add a job, create its task in src/jobs/tasks/ (src/jobs/tasks/example.js
 * is a working task) and add an entry here in this format:
 *
 *   {
 *     name: "example",
 *     path: taskPath("example.js"),
 *     cron: "0 6 * * 1-5", // Monday to Friday at 06:00
 *     closeWorkerAfterMs: 2 * 60_000,
 *     worker: {
 *       workerData: { greeting: "Good morning" }, // available to the task as `params`
 *     },
 *   },
 */
export const jobList = [
  // Part of the framework's sign-in: keep it in every project.
  {
    name: "delete-expired-refresh-tokens",
    path: taskPath("deleteExpiredRefreshTokens.js"),
    cron: "30 2 * * *", // every day at 02:30
  },
];
