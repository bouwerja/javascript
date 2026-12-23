import express from "express";
import cors from "cors";
import helmet from "helmet";
import { createApiRouter } from "./routes/index.js";
import { ConfigurationError, MissingDependencyError, NotFoundError } from "./errors.js";
import { DEFAULT_LOGIN_RATE_LIMIT, DEFAULT_LOGIN_SLOWDOWN, DEFAULT_RATE_LIMIT } from "./config.js";
import {
  createAuthMiddleware,
  createJwtVerifier,
  createStaticTokenVerifier,
} from "./middleware/auth.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { createLoginSlowdown } from "./utils/loginSlowdown.js";
import { createTokenService } from "./utils/tokens.js";
import { createHealthHandler } from "./health/index.js";

/**
 * Builds the Express application. It has no side effects (no database
 * connection, no listening socket), so tests can create as many as they need.
 *
 *   models        the model instances routes use (see src/register.js);
 *                 models.user and models.refreshToken are required for sign-in
 *   config        the result of loadConfig(), or the subset of it that matters;
 *                 config.jwt is required
 *   authenticate  optional middleware that replaces the default authentication
 *   health        optional health check (createHealthCheck in src/health/),
 *                 served at GET /health: no token, no rate limit
 *   documentation optional router for the developer documentation (docs/),
 *                 served at /documentation; only allowed when
 *                 config.nodeEnv is "development" (see src/server.js)
 *
 * Default authentication accepts JWT access tokens (from POST /auth/login)
 * and, if API_TOKENS is set, the static API tokens.
 */
export function createApp({ models, config = {}, authenticate, documentation, health } = {}) {
  if (!models) {
    throw new MissingDependencyError("models", "createApp");
  }
  if (!models.user || !models.refreshToken) {
    throw new MissingDependencyError("models.user and models.refreshToken", "createApp");
  }
  if (!config.jwt) {
    throw new MissingDependencyError("config.jwt", "createApp");
  }
  if (documentation && config.nodeEnv !== "development") {
    throw new ConfigurationError(
      "The developer documentation (/documentation) is only served when NODE_ENV=development.",
    );
  }

  const {
    corsOrigin = false,
    apiPrefix = "/api/v1",
    authDevBypass = false,
    apiTokens = [],
    rateLimit = DEFAULT_RATE_LIMIT,
    loginRateLimit = DEFAULT_LOGIN_RATE_LIMIT,
    loginSlowdown = DEFAULT_LOGIN_SLOWDOWN,
    trustProxy = 0,
    jwt,
  } = config;

  const tokens = createTokenService(jwt);

  const auth =
    authenticate ??
    createAuthMiddleware({
      devBypass: authDevBypass,
      verifiers: [
        ...(apiTokens.length > 0 ? [createStaticTokenVerifier(apiTokens)] : []),
        createJwtVerifier({ tokens, userModel: models.user }),
      ],
    });

  const app = express();

  // Behind a load balancer or reverse proxy, req.ip is the proxy's address
  // unless Express is told how many proxy hops to trust (TRUST_PROXY).
  if (trustProxy > 0) {
    app.set("trust proxy", trustProxy);
  }

  app.use(helmet());
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json({ limit: "100kb" }));

  // Outside the API prefix, so it does not change when the API version does.
  // Not rate limited (reports are cached instead) and needs no token.
  if (health) {
    app.get("/health", createHealthHandler(health));
  }

  // Development only: the developer documentation in docs/.
  if (documentation) {
    app.use("/documentation", documentation);
  }

  app.use(
    apiPrefix,
    createApiRouter({
      models,
      authenticate: auth,
      rateLimit: createRateLimiter(rateLimit),
      sessions: {
        tokens,
        refreshTokenSeconds: jwt.refreshTokenSeconds,
        // Counted per IP address and email, so people sharing an office IP
        // address do not use up each other's attempts.
        loginRateLimit: createRateLimiter({ ...loginRateLimit, keyGenerator: loginKey }),
        // Per account, from every IP address; slows repeated failures, never locks.
        loginSlowdown: createLoginSlowdown(loginSlowdown),
      },
    }),
  );

  app.use((req, res, next) => {
    next(new NotFoundError(`Route ${req.method} ${req.originalUrl}`));
  });

  app.use(errorHandler);

  return app;
}

/** Rate-limit key for POST /auth/login: the client's IP address and the email it tries. */
function loginKey(req) {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  return `${req.ip}|${email}`;
}
