#!/usr/bin/env sh
# One-click local server for Linux/macOS. This starts the headless server: its
# banner, logs and host console appear in this terminal. Players open the printed
# address in a browser; --open opens it here too.
#   ./start-server.sh [port] [--open] [--rebuild] [--print-config]
# Settings live in server-settings.json (see server-settings.example.json).
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install Node.js 18 or newer from https://nodejs.org, then run this again."
  exit 1
fi

exec node scripts/start-local.mjs "$@"
