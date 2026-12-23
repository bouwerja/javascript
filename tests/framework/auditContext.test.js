/**
 * FRAMEWORK TEST: the audit context (src/utils/auditContext.js), which tells
 * BaseModel who is making a change without a user argument.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

import {
  getAuditContext,
  identifyAuditUser,
  runWithAuditContext,
} from "../../src/utils/auditContext.js";
import { InvalidArgumentError } from "../../src/errors.js";

const NOBODY = { userId: null, action: null, requestId: null };

describe("audit context", () => {
  test("outside a context, nobody is known", () => {
    assert.deepEqual(getAuditContext(), NOBODY);
  });

  test("inside a context, the values are seen after every kind of await, and the result is returned", async () => {
    const context = { userId: 7, action: "invoices.create", requestId: "req-1" };

    const result = await runWithAuditContext(context, async () => {
      const seen = [getAuditContext()];
      await sleep(5);
      seen.push(getAuditContext());
      await new Promise((resolve) => setImmediate(resolve));
      seen.push(getAuditContext());
      await Promise.resolve();
      seen.push(getAuditContext());
      return seen;
    });

    assert.deepEqual(result, [context, context, context, context]);
    assert.deepEqual(getAuditContext(), NOBODY, "the context ends with the function");
  });

  test("requests running at the same time never see each other's user", async () => {
    const runs = Array.from({ length: 20 }, (_, i) =>
      runWithAuditContext({ userId: i, action: "things.update", requestId: `req-${i}` }, async () => {
        await sleep(Math.floor(Math.random() * 10));
        const first = getAuditContext();
        await sleep(Math.floor(Math.random() * 10));
        return [i, first, getAuditContext()];
      }),
    );

    for (const [i, first, last] of await Promise.all(runs)) {
      assert.deepEqual(first, { userId: i, action: "things.update", requestId: `req-${i}` });
      assert.deepEqual(last, first);
    }
  });

  test("missing values are recorded as null", async () => {
    await runWithAuditContext({ action: "open.ping" }, async () => {
      assert.deepEqual(getAuditContext(), { userId: null, action: "open.ping", requestId: null });
    });
  });

  test("0 is a valid user id (the scheduled-jobs user)", async () => {
    await runWithAuditContext({ userId: 0, action: "job:example" }, async () => {
      assert.equal(getAuditContext().userId, 0);
    });
  });

  test("rejects a user id that is not a whole number, and a missing function", () => {
    assert.throws(() => runWithAuditContext({ userId: "7" }, () => {}), InvalidArgumentError);
    assert.throws(() => runWithAuditContext({ userId: -1 }, () => {}), InvalidArgumentError);
    assert.throws(() => runWithAuditContext({ action: 5 }, () => {}), InvalidArgumentError);
    assert.throws(() => runWithAuditContext({ userId: 1 }), InvalidArgumentError);
  });

  describe("identifyAuditUser", () => {
    test("fills in the user when the request started without one", async () => {
      await runWithAuditContext({ action: "auth.login", requestId: "req-2" }, async () => {
        identifyAuditUser(12);
        await sleep(1);
        assert.deepEqual(getAuditContext(), { userId: 12, action: "auth.login", requestId: "req-2" });
      });
    });

    test("never replaces a signed-in user", async () => {
      await runWithAuditContext({ userId: 3, action: "users.update" }, async () => {
        identifyAuditUser(12);
        assert.equal(getAuditContext().userId, 3);
      });
    });

    test("does nothing outside a context", () => {
      identifyAuditUser(12);
      assert.deepEqual(getAuditContext(), NOBODY);
    });
  });
});
