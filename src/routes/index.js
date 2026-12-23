import { Router } from "express";
import { MissingDependencyError } from "../errors.js";
import { createAccountRoutes } from "./accountRoutes.js";
import { createAuthRoutes } from "./authRoutes.js";
import { createUserRoutes } from "./userRoutes.js";

/**
 * The API router, mounted at API_PREFIX (default /api/v1).
 *
 * Each resource has its own routes file that returns a Router; mount it below.
 *
 *   sessions  { tokens, refreshTokenSeconds, loginRateLimit, loginSlowdown } for the /auth routes
 */
export function createApiRouter({ models, authenticate, rateLimit, sessions }) {
  if (!authenticate) {
    throw new MissingDependencyError("authenticate middleware", "createApiRouter");
  }
  if (!sessions) {
    throw new MissingDependencyError("sessions", "createApiRouter");
  }

  const router = Router();

  // GET /health is served by src/app.js, outside the API prefix.

  // Every route below is rate limited. The limit runs before authentication,
  // so failed token guesses count towards it.
  if (rateLimit) {
    router.use(rateLimit);
  }

  // Sign-in routes: public, because they are how a client gets a token.
  router.use("/auth", createAuthRoutes({ models, ...sessions }));

  // Every route below requires authentication.
  router.use(authenticate);

  router.use("/account", createAccountRoutes({ models }));
  router.use("/users", createUserRoutes({ models }));

  return router;
}
