import { Router } from "express";
import { ACCESS } from "../constants/access.js";
import { UserController } from "../controllers/userController.js";
import { protect } from "../middleware/authorise.js";

/**
 * Example resource routes, mounted at /users in src/routes/index.js.
 *
 * protect() puts a role check in front of every handler of the controller,
 * using the lists in ACCESS.users (src/constants/access.js).
 */
export function createUserRoutes({ models }) {
  const users = protect(new UserController({ userModel: models.user }), ACCESS.users);

  const router = Router();

  router.get("/", users.list);
  router.get("/:id", users.getById);
  router.post("/", users.create);

  return router;
}
