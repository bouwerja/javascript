/**
 * Example task. To schedule it, add an entry to src/jobs/list.js
 * (the comment there shows one), then set SCHEDULER_ENABLED=true.
 * Copy this file to create a new task; deleteExpiredRefreshTokens.js is a
 * real one.
 */
import { runJob } from "../runJob.js";
// import { SomeModel } from "../../models/someModel.js";

await runJob("example", async ({ db, params, signal, log }) => {
  if (signal.aborted) return;

  // const model = new SomeModel(db);
  // await model.doSomething();

  log(params.greeting ?? "Example job ran.");
});
