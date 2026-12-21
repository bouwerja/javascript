import { ROLES } from "./roles.js";

/**
 * Which roles may call each controller function.
 *
 * One entry per controller (named as in its super("users", ...) call), with
 * one array of role ids per request handler. The routes file applies it with
 * protect():
 *
 *   const users = protect(new UserController({ userModel }), ACCESS.users);
 *
 * Rules (checked when the server starts; it refuses to start if one is broken):
 *   - every function of a protected controller needs a list here,
 *   - a list must contain at least one role,
 *   - every id must be a role from src/constants/roles.js,
 *   - every name here must match a function the controller has.
 *
 * A caller whose role is not on the list receives 403 Forbidden.
 *
 * Public routes such as POST /auth/login are not listed here: they sit above
 * authentication in src/routes/index.js.
 */
export const ACCESS = Object.freeze({
  // The signed-in user's own account. SERVICE callers (API_TOKENS) have no user record.
  account: Object.freeze({
    me: Object.freeze([ROLES.ADMIN, ROLES.USER]),
    changePassword: Object.freeze([ROLES.ADMIN, ROLES.USER]),
  }),

  users: Object.freeze({
    list: Object.freeze([ROLES.ADMIN]),
    getById: Object.freeze([ROLES.ADMIN, ROLES.USER]),
    create: Object.freeze([ROLES.ADMIN, ROLES.SERVICE]),
  }),
});
