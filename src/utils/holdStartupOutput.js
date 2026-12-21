import { holdStartupOutput } from "./logger.js";

/**
 * Imported first by src/server.js (ES modules load in import order), so that
 * outside development nothing printed while the rest of the application loads
 * reaches the console. See holdStartupOutput in ./logger.js.
 */
holdStartupOutput(process.env.NODE_ENV);
