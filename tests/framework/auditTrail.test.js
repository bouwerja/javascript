/**
 * FRAMEWORK TEST: who each change is recorded against in the audit log
 * (event_log.user_id, action and request_id), through the real app over
 * HTTP, with in-memory storage. No model method is given a user.
 */
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { ROLES } from "../../src/constants/roles.js";
import { buildUser, startTestServer, testUserFor, TEST_PASSWORD } from "../helpers/index.js";

const ADMIN = testUserFor(ROLES.ADMIN);
const SERVICE = testUserFor(ROLES.SERVICE);

/** The audit fields that say who made a change. */
const who = (entry) => ({ userId: entry.userId, action: entry.action, requestId: entry.requestId });

describe("audit trail", () => {
  let api;

  beforeEach(async () => {
    api = await startTestServer();
  });

  afterEach(async () => {
    await api.close();
  });

  describe("requests from a signed-in user", () => {
    test("record the user, the controller function and the request id", async () => {
      const res = await api.request("POST", "/users", { body: buildUser() });

      assert.equal(res.status, 201);
      const entry = api.stores.user.auditLog.at(-1);
      assert.equal(entry.operationType, "INSERT");
      assert.deepEqual(who(entry), {
        userId: ADMIN.id,
        action: "users.create",
        requestId: res.headers.get("x-request-id"),
      });
    });

    test("requests running at the same time are each recorded against their own user", async () => {
      const roles = Array.from({ length: 12 }, (_, i) => (i % 2 ? ROLES.SERVICE : ROLES.ADMIN));

      const responses = await Promise.all(
        roles.map((role) => api.request("POST", "/users", { role, body: buildUser() })),
      );

      const entries = api.stores.user.auditLog.filter((entry) => entry.action === "users.create");
      assert.equal(entries.length, roles.length);
      responses.forEach((res, i) => {
        assert.equal(res.status, 201);
        const entry = entries.find((e) => e.requestId === res.headers.get("x-request-id"));
        assert.ok(entry, "every request has its own audit row");
        assert.equal(entry.userId, roles[i] === ROLES.ADMIN ? ADMIN.id : SERVICE.id);
      });
    });

    test("a static API token has no user, so only the action and request are recorded", async () => {
      await api.close();
      api = await startTestServer({ config: { apiTokens: ["machine-token-123"] } });

      const res = await api.request("POST", "/users", {
        auth: false,
        headers: { Authorization: "Bearer machine-token-123" },
        body: buildUser(),
      });

      assert.equal(res.status, 201);
      assert.deepEqual(who(api.stores.user.auditLog.at(-1)), {
        userId: null,
        action: "users.create",
        requestId: res.headers.get("x-request-id"),
      });
    });
  });

  describe("signing in (no signed-in user yet)", () => {
    let user;

    beforeEach(async () => {
      user = await api.models.user.create(buildUser({ password: TEST_PASSWORD }));
    });

    const login = () =>
      api.request("POST", "/auth/login", {
        auth: false,
        body: { email: user.email, password: TEST_PASSWORD },
      });
    const tokenAudit = () => api.stores.refreshToken.auditLog;

    test("login records the new refresh token as the user's own change", async () => {
      const res = await login();

      assert.equal(res.status, 200);
      assert.deepEqual(who(tokenAudit().at(-1)), {
        userId: user.id,
        action: "auth.login",
        requestId: res.headers.get("x-request-id"),
      });
    });

    test("refresh records both changes (new token issued, old token used) against the token's user", async () => {
      const { body } = await login();

      const res = await api.request("POST", "/auth/refresh", {
        auth: false,
        body: { refreshToken: body.data.refreshToken },
      });

      assert.equal(res.status, 200);
      const entries = tokenAudit().filter((entry) => entry.action === "auth.refresh");
      assert.deepEqual(
        entries.map((entry) => [entry.operationType, entry.userId]),
        [
          ["INSERT", user.id], // the replacement is stored first...
          ["UPDATE", user.id], // ...then the old token is claimed
        ],
      );
      assert.ok(entries.every((entry) => entry.requestId === res.headers.get("x-request-id")));
    });

    test("logout records the revocation against the token's user", async () => {
      const { body } = await login();

      const res = await api.request("POST", "/auth/logout", {
        auth: false,
        body: { refreshToken: body.data.refreshToken },
      });

      assert.equal(res.status, 204);
      assert.deepEqual(who(tokenAudit().at(-1)), {
        userId: user.id,
        action: "auth.logout",
        requestId: res.headers.get("x-request-id"),
      });
    });

    test("a failed sign-in changes nothing, so it writes no audit row", async () => {
      const before = tokenAudit().length;

      const res = await api.request("POST", "/auth/login", {
        auth: false,
        body: { email: user.email, password: "not-the-password" },
      });

      assert.equal(res.status, 401);
      assert.equal(tokenAudit().length, before);
    });

    test("changing a password records the user on the password change and on every revoked session", async () => {
      const { body } = await login();
      await login();

      const res = await api.request("PUT", "/account/password", {
        auth: false,
        headers: { Authorization: `Bearer ${body.data.accessToken}` },
        body: { currentPassword: TEST_PASSWORD, newPassword: "a-brand-new-passphrase" },
      });

      assert.equal(res.status, 204);
      const changes = [...api.stores.user.auditLog, ...tokenAudit()].filter(
        (entry) => entry.action === "account.changePassword",
      );
      assert.equal(changes.length, 3); // the password, and two sessions
      assert.ok(changes.every((entry) => entry.userId === user.id));
    });
  });

  test("a change made outside a request records nobody", async () => {
    await api.models.user.create(buildUser());

    assert.deepEqual(who(api.stores.user.auditLog.at(-1)), {
      userId: null,
      action: null,
      requestId: null,
    });
  });
});
