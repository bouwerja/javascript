/**
 * FRAMEWORK TEST: the authentication middleware and token verifiers in
 * src/middleware/auth.js.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  createAuthMiddleware,
  createJwtVerifier,
  createStaticTokenVerifier,
  DEV_USER,
  API_CLIENT_USER,
} from "../../src/middleware/auth.js";
import { createTokenService } from "../../src/utils/tokens.js";
import { UserModel } from "../../src/models/userModel.js";
import {
  DatabaseError,
  MissingDependencyError,
  UnauthorizedError,
} from "../../src/errors.js";
import { ROLES } from "../../src/constants/roles.js";
import { mockRequest, mockResponse } from "../helpers/httpMocks.js";
import { createInMemoryModel, buildUser, TEST_JWT } from "../helpers/index.js";

/** Runs the middleware and reports whether next() was called. */
async function run(middleware, headers = {}) {
  const req = mockRequest({ headers });
  let nextCalled = false;
  await middleware(req, mockResponse(), () => {
    nextCalled = true;
  });
  return { req, nextCalled };
}

const staticOnly = () =>
  createAuthMiddleware({ verifiers: [createStaticTokenVerifier(["secret"])] });

describe("createAuthMiddleware", () => {
  test("rejects a request without an Authorization header", async () => {
    await assert.rejects(run(staticOnly()), UnauthorizedError);
  });

  test("rejects a header that is not a bearer token", async () => {
    await assert.rejects(run(staticOnly(), { authorization: "Basic abc" }), UnauthorizedError);
  });

  test("rejects an empty bearer token", async () => {
    await assert.rejects(run(staticOnly(), { authorization: "Bearer    " }), {
      name: UnauthorizedError.name,
      message: "Missing bearer token",
    });
  });

  test("rejects a token no verifier accepts", async () => {
    await assert.rejects(run(staticOnly(), { authorization: "Bearer guess" }), UnauthorizedError);
  });

  test("uses the first verifier that accepts the token", async () => {
    const auth = createAuthMiddleware({
      verifiers: [
        async () => {
          throw new UnauthorizedError("Not mine");
        },
        async () => ({ id: 7, name: "Second", roleId: ROLES.USER }),
      ],
    });

    const { req, nextCalled } = await run(auth, { authorization: "Bearer abc" });

    assert.equal(nextCalled, true);
    assert.equal(req.user.name, "Second");
  });

  test("reports the last verifier's reason when none accepts the token", async () => {
    const auth = createAuthMiddleware({
      verifiers: [
        createStaticTokenVerifier(["secret"]),
        async () => {
          throw new UnauthorizedError("Token has expired");
        },
      ],
    });

    await assert.rejects(run(auth, { authorization: "Bearer old" }), {
      message: "Token has expired",
    });
  });

  test("stops at an error that is not UnauthorizedError", async () => {
    const auth = createAuthMiddleware({
      verifiers: [
        async () => {
          throw new DatabaseError("Connection lost");
        },
        async () => ({ id: 1, roleId: ROLES.ADMIN }),
      ],
    });

    await assert.rejects(run(auth, { authorization: "Bearer abc" }), DatabaseError);
  });

  test("rejects the request if a verifier returns nothing", async () => {
    const auth = createAuthMiddleware({ verifiers: [async () => undefined] });

    await assert.rejects(run(auth, { authorization: "Bearer anything" }), UnauthorizedError);
  });

  test("needs at least one verifier unless the dev bypass is on", () => {
    assert.throws(() => createAuthMiddleware(), MissingDependencyError);
    assert.doesNotThrow(() => createAuthMiddleware({ devBypass: true }));
  });

  test("dev bypass treats a request without a header as the dev user", async () => {
    const { req, nextCalled } = await run(createAuthMiddleware({ devBypass: true }));

    assert.equal(nextCalled, true);
    assert.deepEqual(req.user, DEV_USER);
  });

  test("dev bypass still checks real tokens", async () => {
    const auth = createAuthMiddleware({
      devBypass: true,
      verifiers: [createStaticTokenVerifier(["secret"])],
    });

    await assert.rejects(run(auth, { authorization: "Bearer wrong" }), UnauthorizedError);
  });
});

describe("createStaticTokenVerifier", () => {
  test("accepts a configured token as the API client (SERVICE role)", async () => {
    const user = await createStaticTokenVerifier(["secret"])("secret");

    assert.deepEqual(user, API_CLIENT_USER);
    assert.equal(user.roleId, ROLES.SERVICE);
  });

  test("rejects every token when none are configured", async () => {
    await assert.rejects(createStaticTokenVerifier([])("anything"), UnauthorizedError);
  });
});

describe("createJwtVerifier", () => {
  function setup() {
    const { model } = createInMemoryModel(UserModel);
    const tokens = createTokenService(TEST_JWT);
    const verify = createJwtVerifier({ tokens, userModel: model });
    return { model, tokens, verify };
  }

  test("returns the user from the database, with its current role", async () => {
    const { model, tokens, verify } = setup();
    const user = await model.create(buildUser({ roleId: ROLES.USER }));
    const token = await tokens.signAccessToken(user);
    await model.update(user.id, { roleId: ROLES.ADMIN });

    const signedIn = await verify(token);

    assert.equal(signedIn.id, user.id);
    assert.equal(signedIn.roleId, ROLES.ADMIN);
  });

  test("rejects a valid token for a user that no longer exists", async () => {
    const { model, tokens, verify } = setup();
    const user = await model.create(buildUser());
    const token = await tokens.signAccessToken(user);
    await model.delete(user.id);

    await assert.rejects(verify(token), UnauthorizedError);
  });

  test("rejects a token that is not a valid JWT", async () => {
    const { verify } = setup();

    await assert.rejects(verify("not-a-jwt"), UnauthorizedError);
  });

  test("needs a token service and a user model", () => {
    assert.throws(() => createJwtVerifier({}), MissingDependencyError);
  });
});
