import { parentPort, workerData } from "node:worker_threads";
import { db, pool } from "../db/index.js";
import { JOBS_USER_ID } from "../constants/systemUsers.js";
import { runWithAuditContext } from "../utils/auditContext.js";
import { configureLoggerFromEnv, logger } from "../utils/logger.js";
import { formatLocalTime } from "../utils/time.js";

/**
 * Runs a scheduled task inside its worker thread. Every file in
 * src/jobs/tasks/ calls it once, at the top level:
 *
 *   await runJob("my-job", async ({ db, params, signal, log }) => { ... });
 *
 * The task receives:
 *   db      the Drizzle database (each worker has its own connection pool)
 *   params  the job's workerData from src/jobs/list.js
 *   signal  an AbortSignal, aborted when the scheduler asks the job to stop;
 *           check `signal.aborted` between steps
 *   log     log(message, details?): logger.info, prefixed with the job name and
 *           start time (printed in development, written to LOG_DIR otherwise)
 *
 * The task runs as the jobs user: every change it makes through a model is
 * recorded in event_log with user_id = JOBS_USER_ID (src/constants/systemUsers.js)
 * and action = "job:<name>". Tasks pass no user to models.
 *
 * The connection pool is closed when the task finishes, so the worker can exit.
 * An error thrown by the task is reported by the scheduler's error handler.
 */
export async function runJob(name, task) {
  const started = Date.now();
  const startedAt = formatLocalTime(started);
  // Each job runs in its own worker thread, with its own copy of the logger.
  configureLoggerFromEnv();
  const log = (message, details) => logger.info(`[Job:${name} | ${startedAt}] ${message}`, details);

  const { job: _breeMeta, ...params } = workerData ?? {};

  const controller = new AbortController();
  const onMessage = (message) => {
    if (message === "cancel") {
      log("Cancellation requested; finishing the current step.");
      controller.abort();
    }
  };

  parentPort?.on("message", onMessage);

  try {
    await runWithAuditContext({ userId: JOBS_USER_ID, action: `job:${name}` }, () =>
      task({ db, params, signal: controller.signal, log }),
    );

    log(`Completed in ${Date.now() - started} ms.`);
  } finally {
    parentPort?.off("message", onMessage);
    await pool.end();
  }

  parentPort?.postMessage("done");
}
