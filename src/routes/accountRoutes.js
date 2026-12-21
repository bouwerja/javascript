import { Router } from "express";
import { ACCESS } from "../constants/access.js";
import { AccountController } from "../controllers/accountController.js";
import { protect } from "../middleware/authorise.js";

/** The signed-in user's own account, mounted at /account in src/routes/index.js. */
export function createAccountRoutes({ models }) {
  const account = protect(
    new AccountController({
      userModel: models.user,
      refreshTokenModel: models.refreshToken,
    }),
    ACCESS.account,
  );

  const router = Router();

  router.get("/", account.me);
  router.put("/password", account.changePassword);

  return router;
}
