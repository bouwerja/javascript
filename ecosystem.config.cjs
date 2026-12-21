/**
 * PM2 process file, used by setup/post_script.sh:
 *
 *   pm2 startOrReload ecosystem.config.cjs --update-env
 *
 * Environment variables read when PM2 loads this file:
 *   APP_NAME  process name (default: the "name" in package.json)
 *   ENV_FILE  env file passed to Node (default: .env in this folder)
 */
const path = require("node:path");
const pkg = require("./package.json");

const envFile = process.env.ENV_FILE || path.join(__dirname, ".env");

module.exports = {
  apps: [
    {
      name: process.env.APP_NAME || pkg.name,
      cwd: __dirname,
      script: "src/server.js",
      node_args: `--env-file=${envFile}`,
      min_uptime: "5s",
      max_restarts: 10,
      // Longer than the server's own 10-second graceful shutdown.
      kill_timeout: 12_000,
    },
  ],
};
