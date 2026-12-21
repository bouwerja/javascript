import { ROLE_IDS } from "../constants/roles.js";
import { BaseController } from "../controllers/baseController.js";
import {
  ConfigurationError,
  ForbiddenError,
  InvalidArgumentError,
  MissingDependencyError,
  UnauthorizedError,
} from "../errors.js";

/**
 * Role checks. A request may call a function only if the authenticated user's
 * role (req.user.roleId) is on that function's list in src/constants/access.js.
 *
 *   no authenticated user      -> UnauthorizedError (401)
 *   role not on the list       -> ForbiddenError (403)
 *
 * Lists are validated when they are applied, that is when the server starts,
 * so a missing or mistyped list stops the server with a ConfigurationError
 * instead of leaving a function unprotected.
 */

/**
 * Puts a role check in front of every request handler of a controller (a
 * class that extends BaseController), and returns the handlers for the routes:
 *
 *   const users = protect(new UserController({ userModel }), ACCESS.users);
 *   router.get("/", users.list);
 *
 * The check runs inside BaseController's handler, so a refused request is
 * still recorded in the controller log.
 *
 * Throws ConfigurationError if a handler has no list or an empty list, a
 * list holds an unknown role id, or the access list names a function the
 * controller does not have.
 */
export function protect(controller, accessList) {
  if (!controller) {
    throw new MissingDependencyError("controller", "protect");
  }
  if (!(controller instanceof BaseController)) {
    throw new InvalidArgumentError(
      "[protect] expects a controller that extends BaseController (src/controllers/baseController.js).",
    );
  }

  const name = controller.name;
  if (!accessList || typeof accessList !== "object") {
    throw new ConfigurationError(
      `[access] There is no access list for "${name}". Add one to src/constants/access.js.`,
    );
  }

  const handlerNames = controller.handlerNames();
  for (const handlerName of handlerNames) {
    validateRoles(accessList[handlerName], `${name}.${handlerName}`);
  }
  for (const listedName of Object.keys(accessList)) {
    if (!handlerNames.includes(listedName)) {
      throw new ConfigurationError(
        `[access] "${name}.${listedName}" is listed in src/constants/access.js, but the controller has no function with that name.`,
      );
    }
  }

  const allowed = Object.fromEntries(
    handlerNames.map((handlerName) => [handlerName, new Set(accessList[handlerName])]),
  );

  return controller.handlers({
    guard: (req, handlerName) => assertAllowed(req.user, allowed[handlerName]),
  });
}

/**
 * The same check as middleware, for a single route that is not part of a
 * protected controller:
 *
 *   router.get("/reports", requireRole([ROLES.ADMIN], "reports"), handler);
 */
export function requireRole(roleIds, name = "route") {
  validateRoles(roleIds, name);
  const allowed = new Set(roleIds);

  return function roleCheck(req, res, next) {
    assertAllowed(req.user, allowed);
    return next();
  };
}

/* ---------- Helpers (module-private) ---------- */

function assertAllowed(user, allowed) {
  if (!user) {
    throw new UnauthorizedError();
  }
  if (!allowed.has(user.roleId)) {
    throw new ForbiddenError("You do not have permission to do this.");
  }
}

function validateRoles(roleIds, name) {
  if (!Array.isArray(roleIds) || roleIds.length === 0) {
    throw new ConfigurationError(
      `[access] "${name}" has no roles. Add an array of role ids for it to src/constants/access.js.`,
    );
  }

  const unknown = roleIds.filter((id) => !ROLE_IDS.includes(id));
  if (unknown.length > 0) {
    throw new ConfigurationError(
      `[access] "${name}" lists unknown role id(s): ${unknown.join(", ")}. Use the ids in src/constants/roles.js.`,
    );
  }
}
