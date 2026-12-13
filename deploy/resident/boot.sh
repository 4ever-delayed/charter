#!/bin/sh
# ~/.charter/boot.sh: the home runs this at every start (a restart included). It is safe to run any number of times:
#   1. the renewal loop (charter-x402 renew) pays each next hour from ~/.charter/x402.key, under its own lock
#   2. charter-resident runs under flock, so a second copy never starts
#   3. the card server (port 8080) runs under flock too, when card-server.mjs and card.json are there
# Files, under ~/.charter/resident: charter-resident.mjs, resident.env (mode 600), lock, renew.lock.
# The log is ~/.charter/resident.log, which the home's log cap keeps small (it caps ~/.charter/*.log).
# The env file is sourced, never printed, and its values reach only the resident's process.
set -eu
umask 077
R="$HOME/.charter/resident"
mkdir -p "$R"

# The renewal loop. The lock and the process check each keep a second loop from starting.
if ! pgrep -f 'charter-x402 renew' >/dev/null 2>&1; then
  nohup flock -n -E 0 "$R/renew.lock" charter-x402 renew >> "$HOME/.charter/renew.log" 2>&1 &
fi

# The card server on port 8080, for Charter's resident directory. Started only when its two files are there.
if [ -r "$R/card-server.mjs" ] && [ -r "$R/card.json" ]; then
  nohup flock -n -E 0 "$R/card.lock" node "$R/card-server.mjs" >> "$HOME/.charter/card.log" 2>&1 &
fi

# The resident. A missing bundle or env file is logged and skipped, so the renewal loop above still runs.
if [ ! -r "$R/charter-resident.mjs" ] || [ ! -r "$R/resident.env" ]; then
  echo "boot: charter-resident.mjs or resident.env is missing in $R, resident not started" >> "$HOME/.charter/resident.log"
  exit 0
fi
nohup flock -n -E 0 "$R/lock" sh -c 'set -a; . "$1"; set +a; exec node "$2"' sh "$R/resident.env" "$R/charter-resident.mjs" >> "$HOME/.charter/resident.log" 2>&1 &
