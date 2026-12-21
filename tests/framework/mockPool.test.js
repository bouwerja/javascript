/**
 * FRAMEWORK TEST: the mock database (src/db/mockPool.js, used when DB_MODE=mock).
 *
 * Runs real Drizzle queries against the mock pool and checks which statements
 * are logged. The logger is mocked, so nothing is printed during the tests.
 * Only mockPool.js is imported, never src/db/index.js.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/mysql2";
import { eq } from "drizzle-orm";

import { createMockPool } from "../../src/db/mockPool.js";
import * as usersSchema from "../../src/db/schema/users.js";
import { logger } from "../../src/utils/logger.js";

const { users } = usersSchema;

/** A Drizzle instance on the mock pool, and the statements logged so far. */
function setup(t) {
  const debug = t.mock.method(logger, "debug", () => {});
  const db = drizzle(createMockPool(), { schema: usersSchema, mode: "default" });
  const logged = () => debug.mock.calls.map((call) => call.arguments[0]);

  return { db, logged };
}

describe("mock database (DB_MODE=mock)", () => {
  test("logs INSERT statements with their values", async (t) => {
    const { db, logged } = setup(t);

    await db.insert(users).values({ name: "Test Person", email: "test@example.com", roleId: 2 });

    assert.equal(logged().length, 1);
    assert.match(logged()[0], /^\[Database\] insert into `users` /);
    assert.match(logged()[0], /test@example\.com/);
  });

  test("logs UPDATE statements with their values", async (t) => {
    const { db, logged } = setup(t);

    await db.update(users).set({ name: "New Name" }).where(eq(users.id, 5));

    assert.equal(logged().length, 1);
    assert.match(logged()[0], /^\[Database\] update `users` set `name` = .New Name. where `users`.`id` = 5$/);
  });

  test("logs DELETE statements with their values", async (t) => {
    const { db, logged } = setup(t);

    await db.delete(users).where(eq(users.id, 5));

    assert.deepEqual(logged(), ["[Database] delete from `users` where `users`.`id` = 5"]);
  });

  test("logs SELECT statements with their values", async (t) => {
    const { db, logged } = setup(t);

    await db.select().from(users).where(eq(users.id, 5));

    assert.equal(logged().length, 1);
    assert.match(logged()[0], /^\[Database\] select .* from `users` where `users`.`id` = 5$/);
  });

  test("does not log the begin and commit around a transaction", async (t) => {
    const { db, logged } = setup(t);

    await db.transaction(async (tx) => {
      await tx.update(users).set({ roleId: 1 }).where(eq(users.id, 7));
    });

    assert.deepEqual(logged(), ["[Database] update `users` set `role_id` = 1 where `users`.`id` = 7"]);
  });
});
