import { Router } from "express";
import { AuthController } from "../controllers/authController.js";

/**
 * Sign-in routes, mounted at /auth in src/routes/index.js. Public: no token
 * is needed, because these are how a client gets one. The handlers come from
 * controller.handlers() rather than protect(), so they have no role check,
 * but every request is still recorded in the controller log.
 *
 * POST /auth/login also has its own stricter rate limit (LOGIN_RATE_LIMIT_*),
 * counted per IP address and email, and AuthController slows repeated failed
 * sign-ins to one account from any address (LOGIN_SLOWDOWN_*).
 */
export function createAuthRoutes({
  models,
  tokens,
  refreshTokenSeconds,
  loginRateLimit,
  loginSlowdown,
}) {
  const auth = new AuthController({
    userModel: models.user,
    refreshTokenModel: models.refreshToken,
    tokens,
    refreshTokenSeconds,
    loginSlowdown,
  }).handlers();

  const router = Router();

  router.post("/login", ...(loginRateLimit ? [loginRateLimit] : []), auth.login);
  router.post("/refresh", auth.refresh);
  router.post("/logout", auth.logout);

  return router;
}
