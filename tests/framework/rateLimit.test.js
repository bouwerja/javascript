/**
 * FRAMEWORK TEST: the rate limiter in src/middleware/rateLimit.js.
 *
 * A controllable clock (`clock.now`) replaces Date.now, so windows can expire
 * without waiting.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createRateLimiter } from "../../src/middleware/rateLimit.js";
import { InvalidArgumentError, TooManyRequestsError } from "../../src/errors.js";
import { mockRequest, mockResponse } from "../helpers/httpMocks.js";

function createClock(start = 1_000_000) {
  let time = start;
  return { now: () => time, advance: (ms) => (time += ms) };
}

/** Sends one request from `ip` through the limiter. */
function hit(limiter, ip = "203.0.113.1") {
  const req = { ...mockRequest(), ip };
  const res = mockResponse();
  let nextCalled = false;
  limiter(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
}

describe("createRateLimiter", () => {
  test("allows requests up to the limit, then throws TooManyRequestsError", () => {
    const limiter = createRateLimiter({ max: 3, windowMs: 60_000, now: createClock().now });

    for (let i = 0; i < 3; i++) {
      assert.equal(hit(limiter).nextCalled, true);
    }
    assert.throws(() => hit(limiter), TooManyRequestsError);
  });

  test("sets the RateLimit headers on every request", () => {
    const clock = createClock();
    const limiter = createRateLimiter({ max: 3, windowMs: 60_000, now: clock.now });

    hit(limiter);
    clock.advance(15_000);
    const { res } = hit(limiter);

    assert.equal(res.getHeader("RateLimit-Limit"), "3");
    assert.equal(res.getHeader("RateLimit-Remaining"), "1");
    assert.equal(res.getHeader("RateLimit-Reset"), "45");
  });

  test("tells a blocked client when to retry", () => {
    const clock = createClock();
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000, now: clock.now });
    hit(limiter);
    clock.advance(20_000);

    const req = { ...mockRequest(), ip: "203.0.113.1" };
    const res = mockResponse();

    assert.throws(() => limiter(req, res, () => {}), TooManyRequestsError);
    assert.equal(res.getHeader("Retry-After"), "40");
  });

  test("allows requests again once the window has passed", () => {
    const clock = createClock();
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000, now: clock.now });
    hit(limiter);
    assert.throws(() => hit(limiter), TooManyRequestsError);

    clock.advance(60_000);

    assert.equal(hit(limiter).nextCalled, true);
  });

  test("counts each client separately", () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000, now: createClock().now });
    hit(limiter, "203.0.113.1");

    assert.equal(hit(limiter, "203.0.113.2").nextCalled, true);
    assert.throws(() => hit(limiter, "203.0.113.1"), TooManyRequestsError);
  });

  test("max 0 turns limiting off and sets no headers", () => {
    const limiter = createRateLimiter({ max: 0, windowMs: 60_000 });

    for (let i = 0; i < 1000; i++) {
      const { res, nextCalled } = hit(limiter);
      assert.equal(nextCalled, true);
      assert.equal(res.getHeader("RateLimit-Limit"), undefined);
    }
  });

  test("rejects invalid settings", () => {
    assert.throws(() => createRateLimiter({ max: -1, windowMs: 60_000 }), InvalidArgumentError);
    assert.throws(() => createRateLimiter({ max: 10, windowMs: 0 }), /windowMs must be/);
    assert.throws(() => createRateLimiter({ windowMs: 60_000 }), /max must be/);
  });
});
