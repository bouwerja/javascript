/**
 * User roles. Every user has one main role, stored as its id in users.role_id.
 *
 * The ids are stored in the database, so never change or reuse one.
 * Give a new role the next unused number, then decide in
 * src/constants/access.js which functions it may call.
 */
export const ROLES = Object.freeze({
  ADMIN: 1,
  USER: 2,
  SERVICE: 3, // API tokens and other system callers
});

/** Every valid role id. */
export const ROLE_IDS = Object.freeze(Object.values(ROLES));

/** The role a new user gets unless another is given. */
export const DEFAULT_ROLE_ID = ROLES.USER;

/** The roles as readable text for messages: "ADMIN (1), USER (2), SERVICE (3)". */
export const ROLE_LIST_TEXT = Object.entries(ROLES)
  .map(([name, id]) => `${name} (${id})`)
  .join(", ");
