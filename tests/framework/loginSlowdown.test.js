/**
 * FRAMEWORK TEST: the per-account sign-in slowdown (src/utils/loginSlowdown.js).
 * A fake clock is passed in, so no test waits.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  createLoginSlowdown,
  FAILURE_MEMORY_MS,
  KNOWN_ADDRESS_MEMORY_MS,
  KNOWN_ADDRESSES_PER_ACCOUNT,
} from "../../src/utils/loginSlowdown.js";
import { InvalidArgumentError } from "../../src/errors.js";

const EMAIL = "alex@example.com";
const HOME = "198.51.100.10"; // where Alex usually signs in
const ATTACKER = "203.0.113.66";

function setup({ afterFailures = 3, maxDelaySeconds = 60 } = {}) {
  let time = Date.parse("2026-12-23T08:00:00Z");
  const clock = {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
  };
  return { slowdown: createLoginSlowdown({ afterFailures, maxDelaySeconds, now: clock.now }), clock };
}

/** One failed attempt that was allowed to go ahead. */
function fail(slowdown, ip = ATTACKER, email = EMAIL) {
  assert.equal(slowdown.startAttempt(email, ip), 0, "this attempt should have been allowed");
}

describe("login slowdown", () => {
  test("the first failures are not slowed", () => {
    const { slowdown } = setup({ afterFailures: 3 });

    fail(slowdown);
    fail(slowdown);
    fail(slowdown);
  });

  test("after that, the wait doubles with each failure: 1, 2, 4 ... seconds", () => {
    const { slowdown, clock } = setup({ afterFailures: 3 });
    for (let i = 0; i < 3; i++) fail(slowdown);

    const waits = [];
    for (let i = 0; i < 4; i++) {
      const wait = slowdown.startAttempt(EMAIL, ATTACKER);
      waits.push(wait);
      clock.advance(wait * 1000);
      fail(slowdown); // the attempt after the wait goes ahead, and fails
    }

    assert.deepEqual(waits, [1, 2, 4, 8]);
  });

  test("the wait never goes above the maximum, so the account is never locked", () => {
    const { slowdown, clock } = setup({ afterFailures: 1, maxDelaySeconds: 30 });
    fail(slowdown);

    for (let i = 0; i < 40; i++) {
      const wait = slowdown.startAttempt(EMAIL, ATTACKER);
      assert.ok(wait <= 30, `waited ${wait} s`);
      clock.advance(wait * 1000);
      fail(slowdown);
    }
    assert.equal(slowdown.startAttempt(EMAIL, ATTACKER), 30);
  });

  test("an attempt during the wait is refused without counting, and says how long is left", () => {
    const { slowdown, clock } = setup({ afterFailures: 1 });
    fail(slowdown); // now 1 s to wait
    clock.advance(1000);
    fail(slowdown); // now 2 s to wait

    clock.advance(500);
    assert.equal(slowdown.startAttempt(EMAIL, ATTACKER), 2); // 1.5 s left, rounded up
    assert.equal(slowdown.startAttempt(EMAIL, ATTACKER), 2); // refusals do not add to the wait
    clock.advance(1500);
    assert.equal(slowdown.startAttempt(EMAIL, ATTACKER), 0);
  });

  test("attempts sent at the same moment cannot all slip through before the first one fails", () => {
    const { slowdown } = setup({ afterFailures: 3 });

    const allowed = Array.from({ length: 50 }, () => slowdown.startAttempt(EMAIL, ATTACKER)).filter(
      (wait) => wait === 0,
    );

    assert.equal(allowed.length, 3);
  });

  test("counts across every IP address", () => {
    const { slowdown } = setup({ afterFailures: 3 });

    fail(slowdown, "203.0.113.1");
    fail(slowdown, "203.0.113.2");
    fail(slowdown, "203.0.113.3");

    assert.equal(slowdown.startAttempt(EMAIL, "203.0.113.4"), 1);
  });

  test("a successful sign-in clears the failures", () => {
    const { slowdown } = setup({ afterFailures: 2 });
    fail(slowdown, HOME);
    slowdown.startAttempt(EMAIL, HOME);
    slowdown.succeeded(EMAIL, HOME);

    fail(slowdown);
    fail(slowdown);
  });

  test("failures are forgotten an hour after the last one", () => {
    const { slowdown, clock } = setup({ afterFailures: 2 });
    fail(slowdown);
    fail(slowdown);
    assert.equal(slowdown.startAttempt(EMAIL, ATTACKER), 1);

    clock.advance(FAILURE_MEMORY_MS + 1);

    fail(slowdown);
    fail(slowdown);
  });

  describe("the owner is never kept out", () => {
    test("an address the account has signed in from is not slowed while someone else attacks", () => {
      const { slowdown } = setup({ afterFailures: 2 });
      slowdown.startAttempt(EMAIL, HOME);
      slowdown.succeeded(EMAIL, HOME);
      fail(slowdown);
      fail(slowdown);

      assert.ok(slowdown.startAttempt(EMAIL, ATTACKER) > 0, "the attacker is slowed");
      assert.equal(slowdown.startAttempt(EMAIL, HOME), 0, "the owner at home is not");
    });

    test("a known address is forgotten after 30 days", () => {
      const { slowdown, clock } = setup({ afterFailures: 1 });
      slowdown.startAttempt(EMAIL, HOME);
      slowdown.succeeded(EMAIL, HOME);

      clock.advance(KNOWN_ADDRESS_MEMORY_MS + 1);
      fail(slowdown);

      assert.equal(slowdown.startAttempt(EMAIL, HOME), 1);
    });

    test(`at most ${KNOWN_ADDRESSES_PER_ACCOUNT} addresses are remembered per account, the most recent`, () => {
      const { slowdown } = setup({ afterFailures: 1 });
      const addresses = Array.from({ length: KNOWN_ADDRESSES_PER_ACCOUNT + 1 }, (_, i) => `198.51.100.${i}`);
      for (const ip of addresses) {
        slowdown.startAttempt(EMAIL, ip);
        slowdown.succeeded(EMAIL, ip);
      }
      fail(slowdown);

      assert.equal(slowdown.startAttempt(EMAIL, addresses[0]), 1, "the oldest was dropped");
      assert.equal(slowdown.startAttempt(EMAIL, addresses.at(-1)), 0);
    });
  });

  test("treats an email the same however it is typed, and whether or not the account exists", () => {
    const { slowdown } = setup({ afterFailures: 2 });

    fail(slowdown, ATTACKER, "Alex@Example.com ");
    fail(slowdown, ATTACKER, "alex@example.com");
    assert.equal(slowdown.startAttempt("ALEX@EXAMPLE.COM", ATTACKER), 1);

    fail(slowdown, ATTACKER, "nobody@example.com");
    fail(slowdown, ATTACKER, "nobody@example.com");
    assert.equal(slowdown.startAttempt("nobody@example.com", ATTACKER), 1);
  });

  test("other accounts are not affected", () => {
    const { slowdown } = setup({ afterFailures: 1 });
    fail(slowdown);

    assert.equal(slowdown.startAttempt("someone.else@example.com", ATTACKER), 0);
  });

  test("a maximum of 0 turns it off", () => {
    const { slowdown } = setup({ afterFailures: 1, maxDelaySeconds: 0 });

    for (let i = 0; i < 20; i++) fail(slowdown);
    assert.equal(slowdown.enabled, false);
  });

  test("rejects invalid settings", () => {
    assert.throws(() => createLoginSlowdown({ afterFailures: 0, maxDelaySeconds: 60 }), InvalidArgumentError);
    assert.throws(() => createLoginSlowdown({ afterFailures: 5, maxDelaySeconds: -1 }), InvalidArgumentError);
    assert.throws(() => createLoginSlowdown({ afterFailures: 5 }), InvalidArgumentError);
  });
});
