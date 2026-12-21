/*
 * Scratch pad for one-off scripts against the app's models and database.
 *
 *   npm run scripting
 *
 * Loads .env.development if it exists. With DB_MODE=mock (the development
 * default) queries are printed instead of run; set DB_MODE=mysql in your env
 * file to work against a real database.
 *
 * This file is not a test: `npm test` only runs files ending in .test.js.
 */

/*
 * DON'T DELETE THESE FUNCTIONS
 */
async function getPublicIP() {
  try {
    const response = await fetch("https://api.ipify.org?format=json");
    const data = await response.json();

    console.log("Public IP: ", data.ip);
    return data.ip;
  } catch (err) {
    console.error("Failed to fetch IP: ", err);
  }
}

async function getDate(dateTime) {
  if (dateTime) {
    if (typeof dateTime !== "string") {
      throw new ValidationError("Date time string is required.");
    }

    const date = new Date(dateTime);
    const timestamp = Math.floor(date.getTime() / 1000);

    return { default: date, unix: timestamp };
  }

  const now = new Date();
  const date = now.toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg" });
  const timestamp = Math.floor(now.getTime() / 1000);

  return { default: date, unix: timestamp };
  // const result = await getDate('2026-03-12');
}

/*
 * SCRIPTS GO DOWN HERE
 */

import { db, pool } from "../src/db/index.js";
import { ValidationError } from "../src/errors.js";
import { UserModel } from "../src/models/userModel.js";

const model = new UserModel(db);

try {
  // Your script goes here, for example:
  // const info = await model.findAll();
  // console.log(info);
} finally {
  // Closes the database connection so the script can exit.
  await pool.end();
}
