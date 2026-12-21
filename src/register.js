/**
 * Model registry.
 *
 * Every model listed in `modelClasses` is created:
 *   - with the real database in src/server.js (through createModels), and
 *   - with in-memory storage in tests (tests/helpers/testServer.js).
 *
 * Register the models that routes need here. Models used only by jobs or
 * scripts can be created where they are used: `new SomeModel(db)`.
 *
 * Model constructors take `(db)` and default their own table, as BaseModel
 * subclasses do.
 *
 * This file must not import src/db/index.js: tests import it, and tests never
 * open a database connection.
 */
import { MissingDependencyError } from "./errors.js";
import { UserModel } from "./models/userModel.js";
import { RefreshTokenModel } from "./models/refreshTokenModel.js";

export const modelClasses = {
  user: UserModel,
  refreshToken: RefreshTokenModel,
};

export function createModels(db) {
  if (!db) {
    throw new MissingDependencyError("db", "createModels");
  }

  return Object.fromEntries(
    Object.entries(modelClasses).map(([key, ModelClass]) => [key, new ModelClass(db)]),
  );
}
