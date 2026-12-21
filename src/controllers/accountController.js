import { BaseController } from "./baseController.js";

/**
 * The signed-in user's own account: GET /account and PUT /account/password.
 * Role-checked with ACCESS.account (src/constants/access.js).
 */
export class AccountController extends BaseController {
  constructor({ userModel, refreshTokenModel } = {}) {
    super("account", { userModel, refreshTokenModel });
  }

  async me(req, res) {
    this.ok(res, await this.userModel.findById(this.currentUser(req).id));
  }

  /**
   * Changes the password and signs the user out of every session, so a
   * stolen refresh token stops working. Access tokens already issued stay
   * valid until they expire (JWT_ACCESS_TOKEN_MINUTES).
   */
  async changePassword(req, res) {
    const input = this.body(req, ["currentPassword", "newPassword"]);
    this.requireText(
      input,
      ["currentPassword", "newPassword"],
      "currentPassword and newPassword are required",
    );

    const { id } = this.currentUser(req);
    await this.userModel.changePassword(id, input.currentPassword, input.newPassword);
    await this.refreshTokenModel.revokeAllForUser(id);

    this.noContent(res);
  }
}
