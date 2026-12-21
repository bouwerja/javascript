import { BaseController } from "./baseController.js";
import { ValidationError } from "../errors.js";
import { EMAIL_PATTERN } from "../utils/validation.js";

/**
 * Example controller for /users. Like every controller, it extends
 * BaseController and uses its methods to read requests (this.body,
 * this.id) and to respond (this.ok, this.created). BaseController records
 * every request in the controller log.
 *
 * Who may call each function is decided in src/constants/access.js and
 * enforced by protect() in the routes file, not here.
 */
export class UserController extends BaseController {
  constructor({ userModel } = {}) {
    super("users", { userModel });
  }

  async list(req, res) {
    this.ok(res, await this.userModel.findAll());
  }

  async getById(req, res) {
    this.ok(res, await this.userModel.findById(this.id(req, "user")));
  }

  async create(req, res) {
    // Only these fields reach the model, so a client cannot choose its own
    // role: new users get the default role (src/constants/roles.js).
    const { name, email, password } = this.body(req, ["name", "email", "password"]);

    this.requireText({ name, email }, ["name", "email"], "Name and email are required");
    if (!EMAIL_PATTERN.test(email.trim())) {
      throw new ValidationError("Email address is invalid");
    }
    if (password !== undefined && typeof password !== "string") {
      throw new ValidationError("Password must be a string");
    }

    // The password is optional: without one, the user cannot sign in yet.
    this.created(res, await this.userModel.create({ name, email, password }));
  }
}
