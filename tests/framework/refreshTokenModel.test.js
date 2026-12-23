/**
 * FRAMEWORK TEST: refresh tokens in src/models/refreshTokenModel.js,
 * with in-memory storage.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { drizzle } from "drizzle-orm/mysql2";

import { RefreshTokenModel } from "../../src/models/refreshTokenModel.js";
import { InvalidArgumentError, UnauthorizedError } from "../../src/errors.js";
import { createMockPool } from "../../src/db/mockPool.js";
import { logger } from "../../src/utils/logger.js";
import { createInMemoryModel } from "../helpers/index.js";

const LIFETIME = 3600;
const USER_ID = 7;

function setup() {
  return createInMemoryModel(RefreshTokenModel);
}

describe("RefreshTokenModel", () => {
  describe("issue", () => {
    test('returns a "<id>.<secret>" token and its expiry', async () => {
      const { model } = setup();

      const { token, expiresAt } = await model.issue(USER_ID, LIFETIME);

      assert.match(token, /^\d+\.[A-Za-z0-9_-]{43}$/);
      assert.ok(expiresAt > new Date());
    });

    test("stores only a hash of the secret, and hides it in the audit log", async () => {
      const { model, rows, auditLog } = setup();

      const { token } = await model.issue(USER_ID, LIFETIME);
      const secret = token.split(".")[1];
      const [row] = rows();

      assert.match(row.tokenHash, /^[0-9a-f]{64}$/);
      assert.ok(!JSON.stringify(rows()).includes(secret));
      assert.equal(auditLog[0].changeData.tokenHash, "[REDACTED]");
    });
  });

  describe("rotate", () => {
    test("returns a new token for the same user and revokes the old one", async () => {
      const { model } = setup();
      const first = await model.issue(USER_ID, LIFETIME);

      const second = await model.rotate(first.token, LIFETIME);

      assert.equal(second.userId, USER_ID);
      assert.notEqual(second.token, first.token);
      await assert.rejects(model.rotate(first.token, LIFETIME), UnauthorizedError);
    });

    test("revokes every token of the user when a used token comes back", async () => {
      const { model, rows } = setup();
      const stolen = await model.issue(USER_ID, LIFETIME);
      const current = await model.rotate(stolen.token, LIFETIME);
      const otherSession = await model.issue(USER_ID, LIFETIME);

      await assert.rejects(model.rotate(stolen.token, LIFETIME), {
        name: UnauthorizedError.name,
        message: "Refresh token has already been used",
      });

      await assert.rejects(model.rotate(current.token, LIFETIME), UnauthorizedError);
      await assert.rejects(model.rotate(otherSession.token, LIFETIME), UnauthorizedError);
      assert.ok(rows().every((row) => row.revokedAt instanceof Date));
    });

    test("two requests using the same token at the same moment: one succeeds, one is refused, and no session survives", async (t) => {
      // Both orders, because either request may reach the database first, and
      // with slow writes, as a busy database would have.
      for (const [winnerFirst, slowWrites] of [
        [true, false],
        [false, false],
        [true, true],
        [false, true],
      ]) {
        const { model, rows } = setup();
        const { token } = await model.issue(USER_ID, LIFETIME);
        const otherSession = await model.issue(USER_ID, LIFETIME);
        if (slowWrites) {
          const insertRecord = model.insertRecord.bind(model);
          t.mock.method(model, "insertRecord", async (...args) => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return insertRecord(...args);
          });
        }

        const calls = [model.rotate(token, LIFETIME), model.rotate(token, LIFETIME)];
        const results = await Promise.allSettled(winnerFirst ? calls : calls.reverse());

        assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
        const refused = results.find((result) => result.status === "rejected").reason;
        assert.equal(refused.message, "Refresh token has already been used");
        // The winner's new token, the loser's and every other session are revoked.
        assert.ok(rows().every((row) => row.revokedAt instanceof Date));
        await assert.rejects(model.rotate(otherSession.token, LIFETIME), UnauthorizedError);
      }
    });

    test("claims the token with a conditional update: unused and not revoked", async (t) => {
      const { model } = setup();
      const { token } = await model.issue(USER_ID, LIFETIME);
      const updateRecordIf = t.mock.method(model, "updateRecordIf");

      await model.rotate(token, LIFETIME);

      assert.equal(updateRecordIf.mock.callCount(), 1);
      const [id, criteria, changes] = updateRecordIf.mock.calls[0].arguments;
      assert.equal(id, Number(token.split(".")[0]));
      assert.deepEqual(criteria, { usedAt: null, revokedAt: null });
      assert.ok(changes.usedAt instanceof Date && changes.revokedAt instanceof Date);
    });

    test("treats 'nothing updated' as reuse: every token of the user is revoked", async (t) => {
      const { model, rows } = setup();
      const { token } = await model.issue(USER_ID, LIFETIME);
      await model.issue(USER_ID, LIFETIME);
      // Another request claimed the token between this request's checks and its claim.
      t.mock.method(model, "updateRecordIf", async () => false);

      await assert.rejects(model.rotate(token, LIFETIME), {
        name: UnauthorizedError.name,
        message: "Refresh token has already been used",
      });
      assert.ok(rows().every((row) => row.revokedAt instanceof Date));
    });

    test("stores the replacement before claiming the old token", async (t) => {
      const { model } = setup();
      const { token } = await model.issue(USER_ID, LIFETIME);
      const order = [];
      const issue = model.issue.bind(model);
      const updateRecordIf = model.updateRecordIf.bind(model);
      t.mock.method(model, "issue", async (...args) => (order.push("issue"), issue(...args)));
      t.mock.method(model, "updateRecordIf", async (...args) => (order.push("claim"), updateRecordIf(...args)));

      await model.rotate(token, LIFETIME);

      assert.deepEqual(order, ["issue", "claim"]);
    });

    test("rejects an expired token", async (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      const { model } = setup();
      const { token } = await model.issue(USER_ID, LIFETIME);

      t.mock.timers.tick((LIFETIME + 1) * 1000);

      await assert.rejects(model.rotate(token, LIFETIME), {
        name: UnauthorizedError.name,
        message: "Refresh token has expired",
      });
    });

    test("rejects a token with the wrong secret, an unknown id or a bad format", async () => {
      const { model } = setup();
      const { token } = await model.issue(USER_ID, LIFETIME);
      const [id, secret] = token.split(".");
      const wrongSecret = `${id}.${secret.slice(0, -1)}${secret.endsWith("A") ? "B" : "A"}`;

      for (const bad of [wrongSecret, `999.${secret}`, "nonsense", "", undefined]) {
        await assert.rejects(model.rotate(bad, LIFETIME), UnauthorizedError);
      }
    });
  });

  describe("revoke", () => {
    test("signs out one session and leaves the others, even if the old token is tried again", async () => {
      const { model } = setup();
      const one = await model.issue(USER_ID, LIFETIME);
      const two = await model.issue(USER_ID, LIFETIME);

      await model.revoke(one.token);

      await assert.rejects(model.rotate(one.token, LIFETIME), {
        name: UnauthorizedError.name,
        message: "Refresh token has been revoked",
      });
      assert.equal((await model.rotate(two.token, LIFETIME)).userId, USER_ID);
    });

    test("does nothing for a token that is already revoked", async () => {
      const { model, auditLog } = setup();
      const { token } = await model.issue(USER_ID, LIFETIME);
      await model.revoke(token);
      const entries = auditLog.length;

      await model.revoke(token);

      assert.equal(auditLog.length, entries);
    });
  });

  describe("revokeAllForUser", () => {
    test("revokes only that user's active tokens, and returns how many", async () => {
      const { model } = setup();
      const mine = await model.issue(USER_ID, LIFETIME);
      await model.issue(USER_ID, LIFETIME);
      const theirs = await model.issue(USER_ID + 1, LIFETIME);

      assert.equal(await model.revokeAllForUser(USER_ID), 2);

      await assert.rejects(model.rotate(mine.token, LIFETIME), UnauthorizedError);
      assert.equal((await model.rotate(theirs.token, LIFETIME)).userId, USER_ID + 1);
    });

    test("uses one updateRecordsBy call: all of the user's active tokens in one statement", async (t) => {
      const { model, auditLog } = setup();
      await model.issue(USER_ID, LIFETIME);
      await model.issue(USER_ID, LIFETIME);
      const updateRecord = t.mock.method(model, "updateRecord");
      const updateRecordsBy = t.mock.method(model, "updateRecordsBy");
      const before = auditLog.length;

      await model.revokeAllForUser(USER_ID);

      assert.equal(updateRecordsBy.mock.callCount(), 1);
      assert.equal(updateRecord.mock.callCount(), 0);
      const [criteria, changes] = updateRecordsBy.mock.calls[0].arguments;
      assert.deepEqual(criteria, { userId: USER_ID, revokedAt: null });
      assert.ok(changes.revokedAt instanceof Date);
      assert.equal(auditLog.length - before, 2); // one audit row per revoked token
    });

    test("sends one UPDATE for every token of the user, after locking them", async (t) => {
      const debug = t.mock.method(logger, "debug", () => {});
      const model = new RefreshTokenModel(drizzle(createMockPool(), { mode: "default" }));

      await model.revokeAllForUser(USER_ID);

      const statements = debug.mock.calls.map((call) => call.arguments[0]);
      assert.match(
        statements[0],
        /^\[Database\] select `id` from `refresh_tokens` where \(`refresh_tokens`.`user_id` = 7 and `refresh_tokens`.`revoked_at` is null\) for update$/,
      );
      assert.equal(statements.filter((sql) => sql.startsWith("[Database] update")).length, 1);
    });
  });

  describe("deleteExpired", () => {
    const HOUR = 3600 * 1000;
    const NOW = new Date("2026-12-21T00:30:00Z");

    /**
     * In-memory model with tokens that expire at the given offsets from NOW.
     * findExpiredIds is a custom query (not emulated in memory), so it is
     * replaced with the same rule applied to the stored rows; its SQL is
     * checked separately below.
     */
    function setupWithTokens(t, expiryOffsets) {
      const memory = setup();
      memory.seed(
        expiryOffsets.map((offset, i) => ({
          userId: USER_ID,
          tokenHash: String(i).padStart(64, "0"),
          expiresAt: new Date(NOW.getTime() + offset),
        })),
      );
      const findExpiredIds = t.mock.method(memory.model, "findExpiredIds", async (before, limit) =>
        memory
          .rows()
          .filter((row) => row.expiresAt < before)
          .sort((a, b) => a.expiresAt - b.expiresAt)
          .slice(0, limit)
          .map((row) => row.id),
      );
      return { ...memory, findExpiredIds };
    }

    test("deletes expired tokens and keeps the rest", async (t) => {
      const { model, rows } = setupWithTokens(t, [-2 * HOUR, -1, 1, 5 * HOUR]);

      const deleted = await model.deleteExpired({ before: NOW });

      assert.equal(deleted, 2);
      assert.deepEqual(
        rows().map((row) => row.expiresAt.getTime() - NOW.getTime()),
        [1, 5 * HOUR],
      );
    });

    test("deletes used and revoked tokens too, once they have expired", async (t) => {
      const { model, rows, seed } = setupWithTokens(t, []);
      seed([
        {
          userId: USER_ID,
          tokenHash: "a".repeat(64),
          expiresAt: new Date(NOW - HOUR),
          usedAt: NOW,
          revokedAt: NOW,
        },
        { userId: USER_ID, tokenHash: "b".repeat(64), expiresAt: new Date(NOW - HOUR), revokedAt: NOW },
      ]);

      assert.equal(await model.deleteExpired({ before: NOW }), 2);
      assert.equal(rows().length, 0);
    });

    test("writes each deletion to the audit log", async (t) => {
      const { model, auditLog } = setupWithTokens(t, [-HOUR, -2 * HOUR]);

      await model.deleteExpired({ before: NOW });

      assert.deepEqual(
        auditLog.map((entry) => [entry.operationType, entry.tableName]),
        [
          ["DELETE", "refresh_tokens"],
          ["DELETE", "refresh_tokens"],
        ],
      );
    });

    test("works through the tokens in batches", async (t) => {
      const { model, rows, findExpiredIds } = setupWithTokens(t, [-1, -2, -3, -4, -5]);

      const deleted = await model.deleteExpired({ before: NOW, batchSize: 2 });

      assert.equal(deleted, 5);
      assert.equal(rows().length, 0);
      assert.equal(findExpiredIds.mock.callCount(), 3); // 2 + 2 + 1
    });

    test("stops between batches once the job is asked to stop", async (t) => {
      const { model, rows } = setupWithTokens(t, [-1, -2, -3, -4]);
      const controller = new AbortController();
      const deleteRecords = model.deleteRecords.bind(model);
      t.mock.method(model, "deleteRecords", async (ids) => {
        const count = await deleteRecords(ids);
        controller.abort();
        return count;
      });

      const deleted = await model.deleteExpired({
        before: NOW,
        batchSize: 2,
        signal: controller.signal,
      });

      assert.equal(deleted, 2);
      assert.equal(rows().length, 2);
    });

    test("returns 0 when nothing has expired", async (t) => {
      const { model } = setupWithTokens(t, [HOUR]);

      assert.equal(await model.deleteExpired({ before: NOW }), 0);
    });

    test("rejects an invalid date or batch size", async (t) => {
      const { model } = setupWithTokens(t, []);

      await assert.rejects(model.deleteExpired({ before: "yesterday" }), InvalidArgumentError);
      await assert.rejects(model.deleteExpired({ batchSize: 0 }), InvalidArgumentError);
    });

    test("findExpiredIds asks the database for tokens that expired before the given time, oldest first", async (t) => {
      const debug = t.mock.method(logger, "debug", () => {});
      const model = new RefreshTokenModel(drizzle(createMockPool(), { mode: "default" }));

      await model.findExpiredIds(NOW, 1000);

      const [statement] = debug.mock.calls[0].arguments;
      assert.match(
        statement,
        /^\[Database\] select `id` from `refresh_tokens` where `refresh_tokens`.`expires_at` < .+ order by `refresh_tokens`.`expires_at` asc limit .?1000.?$/,
      );
    });
  });
});
