/**
 * FRAMEWORK TEST: access tokens (JWT) in src/utils/tokens.js.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { createTokenService } from "../../src/utils/tokens.js";
import { ConfigurationError, UnauthorizedError } from "../../src/errors.js";
import { TEST_JWT } from "../helpers/index.js";

const decodePart = (token, index) =>
  JSON.parse(Buffer.from(token.split(".")[index], "base64url").toString());

describe("createTokenService", () => {
  test("signs a token that verifies back to the user id", async () => {
    const tokens = createTokenService(TEST_JWT);

    const token = await tokens.signAccessToken({ id: 42 });

    assert.deepEqual(await tokens.verifyAccessToken(token), { userId: 42 });
  });

  test("puts only the user id and standard claims in the token", async () => {
    const tokens = createTokenService(TEST_JWT);

    const token = await tokens.signAccessToken({ id: 42, email: "a@example.com", roleId: 1 });
    const header = decodePart(token, 0);
    const claims = decodePart(token, 1);

    assert.deepEqual(header, { alg: "HS256", typ: "JWT" });
    assert.deepEqual(Object.keys(claims).sort(), ["aud", "exp", "iat", "iss", "jti", "sub"]);
    assert.equal(claims.sub, "42");
    assert.equal(claims.exp - claims.iat, TEST_JWT.accessTokenSeconds);
  });

  test("rejects an expired token with 'Token has expired'", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const tokens = createTokenService(TEST_JWT);
    const token = await tokens.signAccessToken({ id: 42 });

    t.mock.timers.tick((TEST_JWT.accessTokenSeconds + 1) * 1000);

    await assert.rejects(tokens.verifyAccessToken(token), {
      name: UnauthorizedError.name,
      message: "Token has expired",
    });
  });

  test("rejects a token signed with another secret", async () => {
    const other = createTokenService({ ...TEST_JWT, secret: "another-secret-that-is-long-enough-012345" });
    const token = await other.signAccessToken({ id: 42 });

    await assert.rejects(createTokenService(TEST_JWT).verifyAccessToken(token), {
      name: UnauthorizedError.name,
      message: "Invalid token",
    });
  });

  test("rejects a token for another issuer or audience", async () => {
    const tokens = createTokenService(TEST_JWT);
    const otherIssuer = createTokenService({ ...TEST_JWT, issuer: "other-api" });
    const otherAudience = createTokenService({ ...TEST_JWT, audience: "other-clients" });

    await assert.rejects(
      tokens.verifyAccessToken(await otherIssuer.signAccessToken({ id: 1 })),
      UnauthorizedError,
    );
    await assert.rejects(
      tokens.verifyAccessToken(await otherAudience.signAccessToken({ id: 1 })),
      UnauthorizedError,
    );
  });

  test("rejects a token whose claims were changed", async () => {
    const tokens = createTokenService(TEST_JWT);
    const [header, , signature] = (await tokens.signAccessToken({ id: 42 })).split(".");
    const forged = Buffer.from(JSON.stringify({ sub: "1" })).toString("base64url");

    await assert.rejects(
      tokens.verifyAccessToken(`${header}.${forged}.${signature}`),
      UnauthorizedError,
    );
  });

  test('rejects an unsigned token (alg "none")', async () => {
    const tokens = createTokenService(TEST_JWT);
    const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${part({ alg: "none", typ: "JWT" })}.${part({
      sub: "1",
      iss: TEST_JWT.issuer,
      aud: TEST_JWT.audience,
      iat: now,
      exp: now + 60,
    })}.`;

    await assert.rejects(tokens.verifyAccessToken(unsigned), UnauthorizedError);
  });

  test("rejects malformed tokens", async () => {
    const tokens = createTokenService(TEST_JWT);

    await assert.rejects(tokens.verifyAccessToken("abc"), UnauthorizedError);
    await assert.rejects(tokens.verifyAccessToken("a.b.c"), UnauthorizedError);
  });

  test("refuses a short secret or missing settings", () => {
    assert.throws(() => createTokenService({ ...TEST_JWT, secret: "short" }), ConfigurationError);
    assert.throws(() => createTokenService({ ...TEST_JWT, issuer: "" }), ConfigurationError);
    assert.throws(
      () => createTokenService({ ...TEST_JWT, accessTokenSeconds: 0 }),
      ConfigurationError,
    );
  });
});
