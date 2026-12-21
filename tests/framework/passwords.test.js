/**
 * FRAMEWORK TEST: password hashing in src/utils/passwords.js.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  assertPasswordStrength,
  hashPassword,
  verifyPassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from "../../src/utils/passwords.js";
import { InvalidArgumentError, ValidationError } from "../../src/errors.js";

const PASSWORD = "correct-horse-battery-staple";

describe("passwords", () => {
  test("hashes into a self-describing scrypt string", async () => {
    const hash = await hashPassword(PASSWORD);

    assert.match(hash, /^scrypt\$15\$8\$3\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    assert.ok(!hash.includes(PASSWORD));
  });

  test("uses a new salt every time", async () => {
    assert.notEqual(await hashPassword(PASSWORD), await hashPassword(PASSWORD));
  });

  test("verifies the right password and rejects a wrong one", async () => {
    const hash = await hashPassword(PASSWORD);

    assert.equal(await verifyPassword(PASSWORD, hash), true);
    assert.equal(await verifyPassword("correct-horse-battery-stapler", hash), false);
    assert.equal(await verifyPassword("", hash), false);
    assert.equal(await verifyPassword(undefined, hash), false);
  });

  test("returns false when there is no stored hash", async () => {
    assert.equal(await verifyPassword(PASSWORD, undefined), false);
    assert.equal(await verifyPassword(PASSWORD, null), false);
  });

  test("rejects an over-long password without matching it", async () => {
    const hash = await hashPassword(PASSWORD);

    assert.equal(await verifyPassword(PASSWORD + "x".repeat(PASSWORD_MAX_LENGTH), hash), false);
  });

  test("throws InvalidArgumentError for a stored hash in the wrong format", async () => {
    await assert.rejects(verifyPassword(PASSWORD, "plain-text"), InvalidArgumentError);
  });

  test("enforces the length rules", () => {
    assert.throws(() => assertPasswordStrength("x".repeat(PASSWORD_MIN_LENGTH - 1)), ValidationError);
    assert.throws(() => assertPasswordStrength("x".repeat(PASSWORD_MAX_LENGTH + 1)), ValidationError);
    assert.throws(() => assertPasswordStrength(12345678901234), ValidationError);
    assert.doesNotThrow(() => assertPasswordStrength("x".repeat(PASSWORD_MIN_LENGTH)));
  });

  test("refuses to hash a password that breaks the rules", async () => {
    await assert.rejects(hashPassword("short"), ValidationError);
  });
});
