/**
 * FRAMEWORK TEST: rate limiting in the real app over HTTP.
 *
 * Each test starts a server with a low limit, so a few requests reach it.
 * All test requests come from 127.0.0.1, so they count as one client.
 */
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";

import { startTestServer } from "../helpers/index.js";

const LOW_LIMIT = { rateLimit: { max: 2, windowMs: 60_000 } };

describe("Rate limiting", () => {
  let api;

  afterEach(async () => {
    await api?.close();
  });

  test("responds 429 with Retry-After once the limit is reached", async () => {
    api = await startTestServer({ config: LOW_LIMIT });

    const first = await api.request("GET", "/users");
    const second = await api.request("GET", "/users");
    const third = await api.request("GET", "/users");

    assert.equal(first.status, 200);
    assert.equal(first.headers.get("ratelimit-limit"), "2");
    assert.equal(first.headers.get("ratelimit-remaining"), "1");
    assert.equal(second.status, 200);
    assert.equal(third.status, 429);
    assert.equal(third.body.success, false);
    assert.equal(third.body.code, 429);
    assert.match(third.body.error.message, /Too many requests/);
    assert.ok(Number(third.headers.get("retry-after")) > 0);
  });

  test("counts unauthenticated requests, so token guessing is limited too", async () => {
    api = await startTestServer({ config: LOW_LIMIT });
    const guess = { auth: false, headers: { Authorization: "Bearer guess" } };

    const first = await api.request("GET", "/users", guess);
    const second = await api.request("GET", "/users", guess);
    const third = await api.request("GET", "/users", guess);

    assert.equal(first.status, 401);
    assert.equal(second.status, 401);
    assert.equal(third.status, 429);
  });

  test("never limits GET /health", async () => {
    const health = { run: async () => ({ healthy: true, status: "pass", failed: [], checks: {} }) };
    api = await startTestServer({ config: LOW_LIMIT, health });
    await api.request("GET", "/users");
    await api.request("GET", "/users");

    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${api.origin}/health`);
      assert.equal(res.status, 200);
    }
  });

  test("RATE_LIMIT_MAX=0 turns limiting off", async () => {
    api = await startTestServer({ config: { rateLimit: { max: 0, windowMs: 60_000 } } });

    for (let i = 0; i < 5; i++) {
      const res = await api.request("GET", "/users");
      assert.equal(res.status, 200);
    }
  });
});
