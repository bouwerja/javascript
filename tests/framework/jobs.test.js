/**
 * FRAMEWORK TEST: scheduled jobs.
 *   - the schedule in src/jobs/list.js (the entries only), and
 *   - runJob() (src/jobs/runJob.js), run in a real worker thread as Bree runs
 *     it, without a database: every change a task makes is recorded against
 *     the jobs user.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { jobList } from "../../src/jobs/list.js";
import { JOBS_USER_ID } from "../../src/constants/systemUsers.js";

describe("job schedule (src/jobs/list.js)", () => {
  test("every job has a unique name, an existing task file and a schedule", () => {
    const names = new Set();

    for (const job of jobList) {
      assert.ok(job.name && !names.has(job.name), `duplicate or missing job name "${job.name}"`);
      names.add(job.name);
      assert.ok(fs.existsSync(job.path), `task file for "${job.name}" not found: ${job.path}`);
      assert.ok(job.cron || job.interval || job.timeout, `"${job.name}" has no schedule`);
    }
  });

  test("deletes expired refresh tokens every night", () => {
    const job = jobList.find((entry) => entry.name === "delete-expired-refresh-tokens");

    assert.ok(job, "the delete-expired-refresh-tokens job is missing from src/jobs/list.js");
    assert.equal(job.cron, "30 2 * * *");
  });
});

describe("runJob", () => {
  test("JOBS_USER_ID is set aside: 0, which is never the id of a real user", () => {
    assert.equal(JOBS_USER_ID, 0);
  });

  test("every change a task makes is recorded against the jobs user and the job's name", async (t) => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "job-test-logs-"));
    t.after(() => fs.rmSync(logDir, { recursive: true, force: true }));

    const messages = await runInWorker(
      `
      const { parentPort } = require("node:worker_threads");
      (async () => {
        const { runJob } = await import(${JSON.stringify(fileUrl("src/jobs/runJob.js"))});
        const { createInMemoryModel } = await import(${JSON.stringify(fileUrl("tests/helpers/inMemoryModel.js"))});
        const { UserModel } = await import(${JSON.stringify(fileUrl("src/models/userModel.js"))});

        await runJob("audit-test", async () => {
          const { model, auditLog } = createInMemoryModel(UserModel);
          const user = await model.create({ name: "Job Created", email: "job@example.com" });
          await model.update(user.id, { name: "Job Renamed" });
          await model.delete(user.id);
          parentPort.postMessage({ auditLog });
        });
      })().catch((err) => parentPort.postMessage({ error: String((err && err.stack) || err) }));
      `,
      // Production settings, so the job writes its log to a folder, not the console.
      { NODE_ENV: "production", LOG_DIR: logDir, DB_MODE: "mock" },
    );

    const failure = messages.find((message) => message?.error);
    assert.equal(failure, undefined, failure?.error);
    const { auditLog } = messages.find((message) => message?.auditLog);
    assert.deepEqual(
      auditLog.map((entry) => [entry.operationType, entry.userId, entry.action, entry.requestId]),
      [
        ["INSERT", JOBS_USER_ID, "job:audit-test", null],
        ["UPDATE", JOBS_USER_ID, "job:audit-test", null],
        ["DELETE", JOBS_USER_ID, "job:audit-test", null],
      ],
    );
    assert.ok(messages.includes("done"), "runJob reports that the job finished");
  });
});

/* ---------- Helpers ---------- */

const PROJECT_ROOT = path.resolve(import.meta.dirname, "../..");

function fileUrl(relativePath) {
  return pathToFileURL(path.join(PROJECT_ROOT, relativePath)).href;
}

/** Runs code in a worker thread with the given environment; resolves with every message it sent. */
function runInWorker(code, env) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const worker = new Worker(code, { eval: true, env: { ...process.env, ...env } });
    worker.on("message", (message) => messages.push(message));
    worker.on("error", reject);
    worker.on("exit", () => resolve(messages));
  });
}
