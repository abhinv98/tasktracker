#!/bin/sh
# Starts the staging copy with our own meetings, all on this machine:
#   the local Convex backend, the local video server, and the web app on http://localhost:3100
# Run it from the staging folder (it has no production settings in it). Ctrl+C stops all three.
set -e
cd "$(dirname "$0")/.."
if grep -q "ecultify.com" .env.local 2>/dev/null; then echo "This folder points at the live backend. Stop."; exit 1; fi
trap 'kill 0' INT TERM EXIT
CONVEX_AGENT_MODE=anonymous npx convex dev --typecheck=disable &
livekit-server --dev --bind 127.0.0.1 &
npx next dev -p 3100 &
wait
