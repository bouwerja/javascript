import Bree from "bree";
import { jobList } from "./list.js";
import { DEFAULT_TIMEZONE } from "../config.js";
import { logger } from "../utils/logger.js";

let bree = null;
let started = false;
let schedulerTimezone = DEFAULT_TIMEZONE;

// The latest run of each job, for the health check (see getSchedulerStatus).
const runs = new Map();

function recordRun(name, changes) {
  runs.set(name, { ...runs.get(name), ...changes });
}

/**
 * Starts the job scheduler. Called by src/server.js when SCHEDULER_ENABLED=true.
 * Returns true if the scheduler is running, false if there are no jobs to run.
 */
export async function startScheduler({ timezone = DEFAULT_TIMEZONE, jobs = jobList } = {}) {
  if (bree) return true;

  if (jobs.length === 0) {
    logger.info("[Scheduler] No jobs registered in src/jobs/list.js.");
    return false;
  }

  bree = new Bree({
    root: false,
    jobs,
    timezone,
    closeWorkerAfterMs: 5 * 60_000,

    // Bree's own messages go through the logger too, never straight to the console.
    logger: {
      debug: schedulerLog("debug"),
      info: schedulerLog("info"),
      warn: schedulerLog("warn"),
      error: schedulerLog("error"),
    },

    workerMessageHandler: ({ name, message }) => {
      if (message === "done") {
        recordRun(name, { lastResult: "succeeded", lastError: null });
        return;
      }

      if (message && (message["watch:import"] || message["watch:require"])) return;

      logger.info(`[Worker:${name}]`, message);
    },

    errorHandler: (error, { name }) => {
      recordRun(name, { lastResult: "failed", lastError: error?.message ?? String(error) });
      logger.error(`[Scheduler] Job "${name}" failed`, error);
    },
  });

  bree.on("worker created", (name) => {
    recordRun(name, { running: true, lastStartedAt: new Date().toISOString() });
  });
  bree.on("worker deleted", (name) => {
    recordRun(name, { running: false, lastFinishedAt: new Date().toISOString() });
  });

  schedulerTimezone = timezone;
  await bree.start();
  started = true;
  logger.info(`[Scheduler] Started ${jobs.length} job(s) in time zone ${timezone}.`);
  return true;
}

/** Bree sometimes logs an Error on its own; keep it whole as the details. */
function schedulerLog(level) {
  return (message, details) => {
    if (message instanceof Error) {
      logger[level](`[Scheduler] ${message.message}`, details ?? message);
    } else {
      logger[level](`[Scheduler] ${message}`, details);
    }
  };
}

/**
 * The scheduler's state, for the health check:
 *   { running, timezone, jobs: [{ name, schedule, running, lastStartedAt,
 *     lastFinishedAt, lastResult ("succeeded" | "failed" | null), lastError }] }
 * A job that has not run since the server started has null for its last run.
 */
export function getSchedulerStatus({ jobs = jobList } = {}) {
  return {
    running: started,
    timezone: schedulerTimezone,
    jobs: jobs.map((job) => {
      const run = runs.get(job.name) ?? {};
      return {
        name: job.name,
        schedule: job.cron ?? job.interval ?? job.timeout ?? job.date ?? null,
        running: run.running ?? false,
        lastStartedAt: run.lastStartedAt ?? null,
        lastFinishedAt: run.lastFinishedAt ?? null,
        lastResult: run.lastResult ?? null,
        lastError: run.lastError ?? null,
      };
    }),
  };
}

export async function stopScheduler() {
  if (!bree) return;

  await bree.stop();
  bree = null;
  started = false;

  logger.info("[Scheduler] Stopped.");
}
