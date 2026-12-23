/**
 * FRAMEWORK TEST: sign-in over HTTP (POST /auth/login, /auth/refresh,
 * /auth/logout, GET /account, PUT /account/password), through the real app,
 * real JWTs and the real authentication middleware, with in-memory storage.
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { ROLES } from "../../src/constants/roles.js";
import { startTestServer, buildUser, TEST_PASSWORD } from "../helpers/index.js";

describe("Auth API", () => {
  let api;
  let user;

  /** Signs in and returns the session data. */
  async function login(email = user.email, password = TEST_PASSWORD) {
    return api.request("POST", "/auth/login", { auth: false, body: { email, password } });
  }

  /** Calls an endpoint with an access token from a login. */
  function withToken(accessToken) {
    return { auth: false, headers: { Authorization: `Bearer ${accessToken}` } };
  }

  beforeEach(async () => {
    api = await startTestServer();
    user = await api.models.user.create(
      buildUser({ email: "alex@example.com", password: TEST_PASSWORD }),
    );
  });

  afterEach(async () => {
    await api.close();
  });

  describe("POST /auth/login", () => {
    test("returns an access token, a refresh token and the user", async () => {
      const res = await login();

      assert.equal(res.status, 200);
      assert.equal(res.body.data.tokenType, "Bearer");
      assert.equal(res.body.data.expiresIn, 900);
      assert.equal(typeof res.body.data.accessToken, "string");
      assert.match(res.body.data.refreshToken, /^\d+\.[A-Za-z0-9_-]{43}$/);
      assert.equal(res.body.data.user.id, user.id);
      assert.equal("passwordHash" in res.body.data.user, false);
    });

    test("the access token signs in to the API", async () => {
      const { body } = await login();

      const res = await api.request("GET", "/account", withToken(body.data.accessToken));

      assert.equal(res.status, 200);
      assert.equal(res.body.data.email, "alex@example.com");
    });

    test("responds 401 with the same message for a wrong password and an unknown email", async () => {
      const wrongPassword = await login("alex@example.com", "not-the-password");
      const unknownEmail = await login("nobody@example.com", TEST_PASSWORD);

      assert.equal(wrongPassword.status, 401);
      assert.equal(unknownEmail.status, 401);
      assert.equal(wrongPassword.body.error.message, "Invalid email or password");
      assert.equal(unknownEmail.body.error.message, "Invalid email or password");
    });

    test("responds 400 when the email or password is missing", async () => {
      const res = await api.request("POST", "/auth/login", { auth: false, body: { email: "a@b.c" } });

      assert.equal(res.status, 400);
    });

    test("has its own rate limit, counted per email", async () => {
      await api.close();
      api = await startTestServer({
        config: { loginRateLimit: { max: 2, windowMs: 60_000 } },
      });

      await login("alex@example.com", "guess-number-one");
      await login("alex@example.com", "guess-number-two");
      const third = await login("alex@example.com", "guess-number-three");
      const otherEmail = await login("someone@example.com", "guess-number-one");

      assert.equal(third.status, 429);
      assert.equal(otherEmail.status, 401);
    });
  });

  describe("per-account slowdown (LOGIN_SLOWDOWN_*)", () => {
    const SLOW_AFTER_TWO = { loginSlowdown: { afterFailures: 2, maxDelaySeconds: 60 } };

    test("after the allowed failures, the account must wait; the right password works once it has", async (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      await api.close();
      api = await startTestServer({ config: SLOW_AFTER_TWO });
      user = await api.models.user.create(
        buildUser({ email: "alex@example.com", password: TEST_PASSWORD }),
      );

      await login("alex@example.com", "guess-number-one");
      await login("alex@example.com", "guess-number-two");
      const tooSoon = await login(); // the right password, but too soon: not checked

      assert.equal(tooSoon.status, 429);
      assert.equal(tooSoon.body.code, 429);
      assert.equal(tooSoon.headers.get("retry-after"), "1");
      assert.equal(tooSoon.body.error.message, "Too many failed sign-ins. Please wait 1 second and try again.");

      t.mock.timers.tick(1000);
      const afterWaiting = await login();

      assert.equal(afterWaiting.status, 200);
    });

    test("is the same for an email that has no account, so it reveals nothing", async () => {
      await api.close();
      api = await startTestServer({ config: SLOW_AFTER_TWO });

      await login("nobody@example.com", "guess-number-one");
      await login("nobody@example.com", "guess-number-two");
      const third = await login("nobody@example.com", "guess-number-three");

      assert.equal(third.status, 429);
      assert.match(third.body.error.message, /^Too many failed sign-ins/);
    });

    test("never slows an address the account has signed in from, so an attacker cannot keep the owner out", async () => {
      await api.close();
      api = await startTestServer({ config: SLOW_AFTER_TWO });
      user = await api.models.user.create(
        buildUser({ email: "alex@example.com", password: TEST_PASSWORD }),
      );
      assert.equal((await login()).status, 200); // the test client's address is now known

      const attempts = [];
      for (let i = 0; i < 4; i++) attempts.push((await login("alex@example.com", `typo-${i}`)).status);

      assert.deepEqual(attempts, [401, 401, 401, 401]);
      assert.equal((await login()).status, 200);
    });
  });

  describe("access tokens", () => {
    test("an expired access token responds 401 'Token has expired'", async (t) => {
      t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
      const { body } = await login();

      t.mock.timers.tick(901_000);
      const res = await api.request("GET", "/account", withToken(body.data.accessToken));

      assert.equal(res.status, 401);
      assert.equal(res.body.error.message, "Token has expired");
    });

    test("a role change takes effect on the next request", async () => {
      const { body } = await login();
      const token = withToken(body.data.accessToken);

      const before = await api.request("GET", "/users", token);
      await api.models.user.update(user.id, { roleId: ROLES.ADMIN });
      const after = await api.request("GET", "/users", token);

      assert.equal(before.status, 403);
      assert.equal(after.status, 200);
    });

    test("a deleted user's token stops working", async () => {
      const { body } = await login();
      await api.models.user.delete(user.id);

      const res = await api.request("GET", "/account", withToken(body.data.accessToken));

      assert.equal(res.status, 401);
    });
  });

  describe("POST /auth/refresh", () => {
    test("returns a new token pair, and the old refresh token stops working", async () => {
      const first = (await login()).body.data;

      const refreshed = await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken: first.refreshToken },
      });
      const reused = await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken: first.refreshToken },
      });

      assert.equal(refreshed.status, 200);
      assert.notEqual(refreshed.body.data.refreshToken, first.refreshToken);
      assert.equal(reused.status, 401);
    });

    test("reusing an old refresh token signs the user out everywhere", async () => {
      const first = (await login()).body.data;
      const second = (
        await api.request("POST", "/auth/refresh", {
          auth: false,
          body: { refreshToken: first.refreshToken },
        })
      ).body.data;

      await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken: first.refreshToken },
      });
      const res = await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken: second.refreshToken },
      });

      assert.equal(res.status, 401);
    });

    test("responds 400 without a refresh token and 401 for a made-up one", async () => {
      const missing = await api.request("POST", "/auth/refresh", { auth: false, body: {} });
      const madeUp = await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken: "1.not-a-real-token" },
      });

      assert.equal(missing.status, 400);
      assert.equal(madeUp.status, 401);
    });
  });

  describe("POST /auth/logout", () => {
    test("revokes the refresh token (204)", async () => {
      const { refreshToken } = (await login()).body.data;

      const res = await api.request("POST", "/auth/logout", { auth: false, body: { refreshToken } });
      const afterwards = await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken },
      });

      assert.equal(res.status, 204);
      assert.equal(afterwards.status, 401);
    });
  });

  describe("PUT /account/password", () => {
    test("changes the password and signs out every session (204)", async () => {
      const session = (await login()).body.data;

      const res = await api.request("PUT", "/account/password", {
        ...withToken(session.accessToken),
        body: { currentPassword: TEST_PASSWORD, newPassword: "a-brand-new-password-42" },
      });

      assert.equal(res.status, 204);
      assert.equal((await login()).status, 401);
      assert.equal((await login(user.email, "a-brand-new-password-42")).status, 200);
      const refresh = await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken: session.refreshToken },
      });
      assert.equal(refresh.status, 401);
    });

    test("responds 400 for a wrong current password or a weak new one", async () => {
      const { accessToken } = (await login()).body.data;

      const wrongCurrent = await api.request("PUT", "/account/password", {
        ...withToken(accessToken),
        body: { currentPassword: "not-the-password", newPassword: "a-brand-new-password-42" },
      });
      const weakNew = await api.request("PUT", "/account/password", {
        ...withToken(accessToken),
        body: { currentPassword: TEST_PASSWORD, newPassword: "short" },
      });

      assert.equal(wrongCurrent.status, 400);
      assert.equal(weakNew.status, 400);
    });
  });

  describe("GET /account", () => {
    test("is not available to SERVICE callers, which have no account", async () => {
      const res = await api.request("GET", "/account", { role: ROLES.SERVICE });

      assert.equal(res.status, 403);
    });

    test("requires a token", async () => {
      const res = await api.request("GET", "/account", { auth: false });

      assert.equal(res.status, 401);
    });
  });

  describe("static API tokens", () => {
    test("still work alongside JWTs, as the SERVICE role", async () => {
      await api.close();
      api = await startTestServer({ config: { apiTokens: ["machine-token-123"] } });
      const asMachine = { auth: false, headers: { Authorization: "Bearer machine-token-123" } };

      const create = await api.request("POST", "/users", { ...asMachine, body: buildUser() });
      const list = await api.request("GET", "/users", asMachine);

      assert.equal(create.status, 201);
      assert.equal(list.status, 403);
    });
  });
});
