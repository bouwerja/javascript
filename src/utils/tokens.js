import { randomUUID } from "node:crypto";
import { SignJWT, errors, jwtVerify } from "jose";
import { MIN_JWT_SECRET_LENGTH } from "../config.js";
import { ConfigurationError, UnauthorizedError } from "../errors.js";

/**
 * Access tokens: signed JWTs (HS256), created and checked with the jose package.
 *
 * An access token holds only the user's id ("sub") and the standard claims.
 * Everything else about the user, including the role, is read from the
 * database on each request (see createJwtVerifier in src/middleware/auth.js),
 * so changes take effect immediately.
 *
 * Settings come from the env file through loadConfig() (config.jwt):
 *   JWT_SECRET                at least 32 characters
 *   JWT_ISSUER, JWT_AUDIENCE  tie tokens to this API
 *   JWT_ACCESS_TOKEN_MINUTES  how long an access token is valid
 */

const ALGORITHM = "HS256";
const TOKEN_TYPE = "JWT";

export function createTokenService({ secret, issuer, audience, accessTokenSeconds } = {}) {
  if (typeof secret !== "string" || secret.length < MIN_JWT_SECRET_LENGTH) {
    throw new ConfigurationError(
      `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters long.`,
    );
  }
  if (!issuer || !audience) {
    throw new ConfigurationError("JWT_ISSUER and JWT_AUDIENCE must be set.");
  }
  if (!Number.isInteger(accessTokenSeconds) || accessTokenSeconds <= 0) {
    throw new ConfigurationError("The access token lifetime must be a positive number of seconds.");
  }

  const key = new TextEncoder().encode(secret);

  return Object.freeze({
    accessTokenSeconds,

    /** Signs an access token for a user ({ id }). */
    async signAccessToken(user) {
      return new SignJWT({})
        .setProtectedHeader({ alg: ALGORITHM, typ: TOKEN_TYPE })
        .setSubject(String(user.id))
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime(`${accessTokenSeconds}s`)
        .setJti(randomUUID())
        .sign(key);
    },

    /**
     * Checks an access token and returns { userId }.
     * Throws UnauthorizedError if it is expired, tampered with, signed with
     * another secret or algorithm, or meant for another issuer or audience.
     */
    async verifyAccessToken(token) {
      let payload;
      try {
        ({ payload } = await jwtVerify(token, key, {
          algorithms: [ALGORITHM],
          typ: TOKEN_TYPE,
          issuer,
          audience,
          requiredClaims: ["sub", "iat", "exp"],
        }));
      } catch (err) {
        if (err instanceof errors.JWTExpired) {
          throw new UnauthorizedError("Token has expired", { cause: err });
        }
        if (err instanceof errors.JOSEError) {
          throw new UnauthorizedError("Invalid token", { cause: err });
        }
        throw err;
      }

      const userId = Number(payload.sub);
      if (!Number.isInteger(userId) || userId <= 0) {
        throw new UnauthorizedError("Invalid token");
      }

      return { userId };
    },
  });
}
