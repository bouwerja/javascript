import http from "node:http";
import { ROLES } from "../../src/constants/roles.js";
import { InvalidArgumentError } from "../../src/errors.js";
import { createInMemoryModel } from "./inMemoryModel.js";

/** JWT settings the test server uses (a fixed test-only secret). */
export const TEST_JWT = Object.freeze({
  secret: "test-only-secret-for-the-test-server-0123456789",
  issuer: "test-api",
  audience: "test-api-clients",
  accessTokenSeconds: 900,
  refreshTokenSeconds: 3600,
});

/**
 * One user per role, added to the user store of every test server, so that
 * requests can sign in as any role:
 *
 *   testUserFor(ROLES.USER) -> { id: 902, name: "Test USER", email: "test-user@example.com", roleId: 2 }
 *
 * They have no password: tests that sign in with a password create their own user.
 */
export const TEST_USERS = Object.freeze(
  Object.entries(ROLES).map(([name, roleId]) =>
    Object.freeze({
      id: 900 + roleId,
      name: `Test ${name}`,
      email: `test-${name.toLowerCase()}@example.com`,
      roleId,
    }),
  ),
);

export function testUserFor(roleId) {
  const user = TEST_USERS.find((candidate) => candidate.roleId === roleId);
  if (!user) {
    throw new InvalidArgumentError(`[testServer] There is no test user for role id ${roleId}.`);
  }
  return user;
}

/**
 * Starts the real Express app on a random free port, backed by in-memory models.
 * No database, no network beyond localhost.
 *
 * Every model registered in src/register.js gets an in-memory store, so new
 * resources work here without changing this file. Requests are signed in with
 * real JWT access tokens, checked by the app's real authentication.
 *
 *   const api = await startTestServer();
 *   const res = await api.request("GET", "/users");
 *   assert.equal(res.status, 200);
 *   await api.close();
 *
 * Returned object:
 *   origin           "http://127.0.0.1:<port>", for routes outside the API prefix
 *   request(method, path, { body, auth = true, role = ROLES.ADMIN, headers })
 *                    -> { status, body, text, headers }
 *   authHeaderFor(roleId)  the Authorization header request() sends for a role
 *   tokens           the app's token service (for example to sign a token yourself)
 *   models           the models the app is using (for example api.models.user)
 *   stores           the in-memory store per model, for assertions
 *                    (for example api.stores.user.auditLog); the user store
 *                    starts with TEST_USERS in it
 *   close()          stops the server; call it in afterEach / after
 *
 * Options:
 *   models   override or add models, for example { user: someOtherModel }
 *            (requests then sign in only if that model knows the TEST_USERS)
 *   config   passed to createApp (for example { apiPrefix: "/api/v2" })
 *   health   a health check ({ run() }) to serve at GET /health; without one,
 *            /health responds 404. Reach it with fetch(`${api.origin}/health`)
 */
export async function startTestServer({ models = {}, config = {}, health } = {}) {
  // Imported here, not at the top of the file, so that model and controller
  // tests (which never start a server) keep working even if the app or one of
  // the registered models fails to load.
  const { createApp } = await import("../../src/app.js");
  const { modelClasses } = await import("../../src/register.js");
  const { createTokenService } = await import("../../src/utils/tokens.js");

  const stores = Object.fromEntries(
    Object.entries(modelClasses).map(([key, ModelClass]) => [key, createInMemoryModel(ModelClass)]),
  );
  stores.user.seed(TEST_USERS);

  const resolvedModels = {
    ...Object.fromEntries(Object.entries(stores).map(([key, store]) => [key, store.model])),
    ...models,
  };

  const apiPrefix = config.apiPrefix ?? "/api/v1";
  const jwt = { ...TEST_JWT, ...config.jwt };
  const app = createApp({
    models: resolvedModels,
    config: { ...config, apiPrefix, jwt },
    health,
  });

  const tokens = createTokenService(jwt);
  const authHeaders = new Map();
  for (const user of TEST_USERS) {
    authHeaders.set(user.roleId, {
      Authorization: `Bearer ${await tokens.signAccessToken(user)}`,
    });
  }

  function authHeaderFor(roleId) {
    const header = authHeaders.get(roleId);
    if (!header) {
      throw new InvalidArgumentError(`[testServer] There is no test user for role id ${roleId}.`);
    }
    return header;
  }

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const baseURL = `${origin}${apiPrefix}`;

  /**
   * Sends a request to the test server, signed in as an Admin by default.
   * - Pass { role: ROLES.USER } to sign in with another role (to test 403s).
   * - Pass { auth: false } to send no token (to test 401s).
   * - Pass a string body to send raw text (for example malformed JSON: body: "{bad").
   */
  async function request(
    method,
    path,
    { body, auth = true, role = ROLES.ADMIN, headers = {} } = {},
  ) {
    const response = await fetch(`${baseURL}${path}`, {
      method,
      headers: {
        ...(body !== undefined && { "Content-Type": "application/json" }),
        ...(auth && authHeaderFor(role)),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });

    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON (for example an HTML error page); `text` still holds the raw body.
    }

    return { status: response.status, headers: response.headers, body: json, text };
  }

  return {
    origin,
    models: resolvedModels,
    stores,
    request,
    authHeaderFor,
    tokens,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
