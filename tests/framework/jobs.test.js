/**
 * FRAMEWORK TEST: the job schedule in src/jobs/list.js.
 * Checks the entries only; the jobs themselves are not run.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { jobList } from "../../src/jobs/list.js";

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
