import { timingSafeEqual } from "node:crypto";
import { MissingDependencyError, NotFoundError, UnauthorizedError } from "../errors.js";
import { ROLES } from "../constants/roles.js";

/** The user attached to requests when AUTH_DEV_BYPASS is on (never in production). */
export const DEV_USER = Object.freeze({ id: 1, name: "Dev User", roleId: ROLES.ADMIN });

/** The user attached to requests authenticated with one of the static API_TOKENS. */
export const API_CLIENT_USER = Object.freeze({
  id: null,
  name: "API Client",
  roleId: ROLES.SERVICE,
});

/**
 * Creates the authentication middleware. In src/routes/index.js, every route
 * registered after `router.use(authenticate)` requires it.
 *
 * The request must carry "Authorization: Bearer <token>". The token is given
 * to each verifier in turn; the first one that accepts it decides the user.
 *
 * Options:
 *   verifiers   async functions (token, req) -> user, each of which throws
 *               UnauthorizedError for a token it does not accept. src/app.js
 *               uses the static API_TOKENS verifier and the JWT verifier.
 *   devBypass   requests with no Authorization header, or with
 *               "Bearer dev-token", are treated as DEV_USER.
 *               loadConfig() refuses to enable this in production.
 *
 * The authenticated user is available to controllers as `req.user`. Its
 * `roleId` decides which functions it may call (src/constants/access.js).
 */
export function createAuthMiddleware({ verifiers = [], devBypass = false } = {}) {
  if (!devBypass && verifiers.length === 0) {
    throw new MissingDependencyError("At least one token verifier", "createAuthMiddleware");
  }

  return async function authenticate(req, res, next) {
    const header = req.headers?.authorization;

    if (devBypass && (!header || header === "Bearer dev-token")) {
      req.user = { ...DEV_USER };
      return next();
    }

    if (typeof header !== "string" || !header.startsWith("Bearer ")) {
      throw new UnauthorizedError("Missing or invalid Authorization header");
    }

    const token = header.slice("Bearer ".length).trim();
    if (!token) {
      throw new UnauthorizedError("Missing bearer token");
    }

    req.user = await verifyWithAny(verifiers, token, req);
    return next();
  };
}

/**
 * Accepts any of the given static tokens (API_TOKENS), compared in constant
 * time, as API_CLIENT_USER (the SERVICE role).
 */
export function createStaticTokenVerifier(tokens = []) {
  const accepted = tokens.filter(Boolean).map((token) => Buffer.from(token));

  return async function verifyStaticToken(token) {
    const candidate = Buffer.from(token);
    const matches = accepted.some(
      (expected) => expected.length === candidate.length && timingSafeEqual(expected, candidate),
    );

    if (!matches) {
      throw new UnauthorizedError("Invalid token");
    }

    return { ...API_CLIENT_USER };
  };
}

/**
 * Accepts access tokens (JWTs) issued by POST /auth/login and /auth/refresh.
 * The user is loaded from the database on every request, so a changed role
 * or a deleted user takes effect immediately.
 *
 *   tokens     the token service from src/utils/tokens.js
 *   userModel  the UserModel
 */
export function createJwtVerifier({ tokens, userModel } = {}) {
  if (!tokens) throw new MissingDependencyError("tokens", "createJwtVerifier");
  if (!userModel) throw new MissingDependencyError("userModel", "createJwtVerifier");

  return async function verifyJwt(token) {
    const { userId } = await tokens.verifyAccessToken(token);

    try {
      const user = await userModel.findById(userId);
      return { id: user.id, name: user.name, email: user.email, roleId: user.roleId };
    } catch (err) {
      if (err instanceof NotFoundError) {
        throw new UnauthorizedError("Invalid token", { cause: err });
      }
      throw err;
    }
  };
}

/* ---------- Helpers (module-private) ---------- */

/**
 * Tries each verifier in order. A verifier that rejects the token with
 * UnauthorizedError passes it to the next one; any other error (for example
 * a DatabaseError) stops the request. If every verifier rejects the token,
 * the last rejection is thrown, so the JWT verifier's message ("Token has
 * expired") reaches the client.
 */
async function verifyWithAny(verifiers, token, req) {
  let rejection = new UnauthorizedError("Invalid token");

  for (const verify of verifiers) {
    try {
      const user = await verify(token, req);

      // A verifier should throw UnauthorizedError itself; this guards against
      // one that returns nothing instead.
      if (!user) {
        throw new UnauthorizedError("Invalid token");
      }

      return user;
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) throw err;
      rejection = err;
    }
  }

  throw rejection;
}
