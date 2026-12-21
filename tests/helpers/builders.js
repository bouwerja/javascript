/**
 * Test data builders.
 *
 * Each builder returns valid data with unique values. Override only the fields
 * your test cares about:
 *
 *   buildUser()                              -> { name: "Test User 1", email: "user1@example.com" }
 *   buildUser({ email: "dup@example.com" })  -> the same, with your email
 *
 * Unique values come from a counter (not Date.now(), which can repeat within
 * the same millisecond and cause random duplicate-key failures).
 *
 * Add a builder here for each new resource, following buildUser().
 */

let sequence = 0;

/** The next number in a sequence shared by all builders. */
export const nextSequence = () => ++sequence;

/** A password that meets the rules in src/utils/passwords.js. */
export const TEST_PASSWORD = "correct-horse-battery-staple";

/** Valid input for UserModel.create() or POST /users. */
export function buildUser(overrides = {}) {
  const n = nextSequence();
  return {
    name: `Test User ${n}`,
    email: `user${n}@example.com`,
    ...overrides,
  };
}
