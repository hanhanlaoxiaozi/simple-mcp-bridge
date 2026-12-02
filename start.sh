#!/usr/bin/env bash
# Start simple-mcp-bridge on macOS/Linux (or Git Bash on Windows).
# All arguments are forwarded to `npm start -- <args>`, e.g. ./start.sh --test
set -u

# Run from the project root regardless of the caller's working directory.
cd "$(dirname "$0")" || exit 1

# exec keeps npm/node's exit status as this script's exit status.
exec npm start -- "$@"
