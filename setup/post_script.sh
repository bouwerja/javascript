#!/bin/bash
#
# Post-deployment script for a Linux server with nvm and PM2 (for example
# Amazon Linux on EC2).
#
# Run it from the folder that holds the newly delivered build, as the last step
# of your deployment pipeline. It:
#   1. loads Node.js through nvm,
#   2. archives the currently deployed version,
#   3. replaces it with the new build,
#   4. restores .env from the archive if the build does not include one,
#   5. installs dependencies, and
#   6. starts or reloads the app with PM2 (ecosystem.config.cjs).
#
# Every setting below can be overridden with an environment variable, e.g.:
#   APP_NAME=my-api NODE_VERSION=v24.15.0 ENV_FILE=/home/ec2-user/env_files/my-api/.env bash setup/post_script.sh
set -eo pipefail

DEPLOY_USER="${DEPLOY_USER:-ec2-user}"
DEPLOY_HOME="${DEPLOY_HOME:-/home/$DEPLOY_USER}"
NODE_VERSION="${NODE_VERSION:-}" # e.g. v24.15.0; empty uses nvm's default
SOURCE_DIR="$(pwd)"

# 1. Load Node.js
export HOME="$DEPLOY_HOME"
export NVM_DIR="${NVM_DIR:-$DEPLOY_HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  if [ -n "$NODE_VERSION" ]; then
    nvm use "$NODE_VERSION" >/dev/null
  fi
fi
export PATH="$PATH:/usr/bin:/usr/local/bin"

APP_NAME="${APP_NAME:-$(node -p "require('./package.json').name")}"
DEST_DIR="${DEST_DIR:-$DEPLOY_HOME/$APP_NAME}"
ARCHIVE_DIR="${ARCHIVE_DIR:-$DEPLOY_HOME/archive/$APP_NAME}"
export APP_NAME

if [ -z "$APP_NAME" ] || [ -z "$DEST_DIR" ] || [ -z "$ARCHIVE_DIR" ]; then
  echo "[Deploy] APP_NAME, DEST_DIR and ARCHIVE_DIR must not be empty." >&2
  exit 1
fi
if [ "$SOURCE_DIR" = "$DEST_DIR" ]; then
  echo "[Deploy] Run this script from the new build's folder, not from $DEST_DIR." >&2
  exit 1
fi

echo "[Deploy] $APP_NAME: $SOURCE_DIR -> $DEST_DIR"

# 2. Archive the current version
echo "[Deploy] Archiving the current version to $ARCHIVE_DIR..."
sudo rm -rf "$ARCHIVE_DIR"
sudo mkdir -p "$ARCHIVE_DIR"
sudo chown "$DEPLOY_USER:$DEPLOY_USER" "$ARCHIVE_DIR"

if [ -d "$DEST_DIR" ]; then
  mv "$DEST_DIR"/* "$ARCHIVE_DIR"/ 2>/dev/null || true
  mv "$DEST_DIR"/.[!.]* "$ARCHIVE_DIR"/ 2>/dev/null || true
fi

# 3. Deploy the new version
echo "[Deploy] Deploying the new version..."
sudo rm -rf "$DEST_DIR"
sudo mkdir -p "$DEST_DIR"
sudo chown -R "$DEPLOY_USER:$DEPLOY_USER" "$DEST_DIR"
cp -R "$SOURCE_DIR/." "$DEST_DIR/"

# 4. Restore the environment file if the build does not include one
for env_file in .env .env.production; do
  if [ ! -f "$DEST_DIR/$env_file" ] && [ -f "$ARCHIVE_DIR/$env_file" ]; then
    cp "$ARCHIVE_DIR/$env_file" "$DEST_DIR/$env_file"
  fi
done

cd "$DEST_DIR"

# 5. Install dependencies
echo "[Deploy] Installing dependencies..."
if [ -f package-lock.json ]; then
  npm ci
else
  npm install
fi

# 6. Start or reload with PM2
echo "[Deploy] Starting the application..."
if [ -f ecosystem.config.cjs ]; then
  pm2 startOrReload ecosystem.config.cjs --update-env
else
  pm2 describe "$APP_NAME" >/dev/null 2>&1 && pm2 restart "$APP_NAME" || pm2 start npm --name "$APP_NAME" -- start
fi

pm2 save
echo "[Deploy] Deployment complete."
