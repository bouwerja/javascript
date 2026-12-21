/**
 * Deletes refresh tokens that have expired. Scheduled in src/jobs/list.js
 * (every night); runs only when SCHEDULER_ENABLED=true.
 *
 * Expired tokens can never be used again, so keeping them only stores
 * personal information (which user signed in, and when) for no purpose.
 * Each deletion is written to the audit log, as every delete is.
 */
import { runJob } from "../runJob.js";
import { RefreshTokenModel } from "../../models/refreshTokenModel.js";

await runJob("delete-expired-refresh-tokens", async ({ db, signal, log }) => {
  const refreshTokens = new RefreshTokenModel(db);

  const deleted = await refreshTokens.deleteExpired({ signal });

  log(`Deleted ${deleted} expired refresh token(s).`);
});
