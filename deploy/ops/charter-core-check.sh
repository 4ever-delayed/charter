#!/bin/bash
# charter-core-check: with charter-core in charge (CHARTER_CORE=on), is it answering, and was a payment not signed?
#
#   charter-core-check.sh [--alert | --watch]
#
# The door writes ${CHARTER_DOOR_DATA}/core-state.json every 10 s and at each payment it did not sign
# (CoreState in src/door/core-shadow.ts). No such file: charter-core is not in charge, and all is well.
# Fails when a payment was not signed in the last BLOCKED_SECONDS (600), when core-ranges.json says a tick was allowed by the
# door's book that kind 2 refuses in that time (CHARTER_CORE_RANGES=shadow), or when the last right answer, or the file
# itself, is older than STALE_SECONDS (25). Every check runs, and every failure is said, together in one message. --alert sends it through charter-alert.sh under the key "core": at once
# for a payment, on the second failure in a row for the rest, so a door that restarts says nothing. --watch does that
# every WATCH_SECONDS (15), for charter-core-watch.service. What to do: docs/ops.md, "charter-core in charge".
set -uo pipefail
export PATH="/usr/local/bin:/usr/bin:/bin"
ENV_FILE="${CHARTER_OPS_ENV:-/etc/charter-ops/env}"
if [ -r "$ENV_FILE" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    k="${line%%=*}"; v="${line#*=}"
    [ -z "${!k+x}" ] && export "$k=$v"
  done < "$ENV_FILE"
fi
FILE="${CHARTER_DOOR_DATA:-/root/charter-door/data}/core-state.json"
RANGES_FILE="${CHARTER_DOOR_DATA:-/root/charter-door/data}/core-ranges.json"
here="$(cd "$(dirname "$0")" && pwd)"
title="Charter core: payments to hosts"

if [ "${1:-}" = "--watch" ]; then
  while :; do
    "$here/charter-core-check.sh" --alert | grep -v '^ok' || true
    sleep "${WATCH_SECONDS:-15}"
  done
fi

alert=0; [ "${1:-}" = "--alert" ] && alert=1
now=$(date +%s)
undo="Undo: remove the CHARTER_CORE settings that are on from door.env and recreate charter-door"

# Every check runs, and every failure is reported, in one alert: one failure never hides another.
fails=(); after=9
failed() { # failed <message> [fails in a row before an alert]
  fails+=("$1")
  [ "${2:-1}" -lt "$after" ] && after="${2:-1}"
  return 0
}
finish() { # finish <message when all is well>
  if [ "${#fails[@]}" -eq 0 ]; then
    echo "ok: $1"
    [ "$alert" = 1 ] && "$here/charter-alert.sh" core ok "$title" "$1"
    exit 0
  fi
  msg="$(printf '%s; ' "${fails[@]}")"; msg="${msg%; }"
  echo "FAIL: $msg"
  [ "$alert" = 1 ] && FAIL_AFTER="$after" "$here/charter-alert.sh" core fail "$title" "$msg"
  exit 1
}

# CHARTER_CORE_RANGES in shadow: a tick the door's book allowed that charter-core's kind 2 refuses (core-ranges.json).
ranges="$(cat "$RANGES_FILE" 2>/dev/null)" && {
  read -r rangesAt rangesCount < <(jq -r '[((.at // 0) / 1000 | floor), (.count // 0)] | @tsv' <<<"$ranges" 2>/dev/null)
  if [[ "${rangesAt:-}" =~ ^[0-9]+$ ]] && [ $(( now - rangesAt )) -lt "${BLOCKED_SECONDS:-600}" ]; then
    failed "kind 2 refuses a tick the door's book allowed ($rangesCount since the door started): $(jq -r '.why // "" | .[0:300]' <<<"$ranges"). Do not set CHARTER_CORE_RANGES=on before this is understood: docs/ops.md, \"Kind 2\""
  fi
}
state="$(cat "$FILE" 2>/dev/null)" || finish "charter-core is not in charge"
read -r at answered blockedAt < <(jq -r '[.at, .answeredAt, .blockedAt] | map((. // 0) / 1000 | floor) | @tsv' <<<"$state" 2>/dev/null)
blocked=$(jq -r '.blocked // 0' <<<"$state" 2>/dev/null)
why=$(jq -r '.why // "" | .[0:300]' <<<"$state" 2>/dev/null)
if ! [[ "${at:-}" =~ ^[0-9]+$ && "${blocked:-}" =~ ^[0-9]+$ ]]; then failed "$FILE does not parse" 2; finish ""; fi
if [ $(( now - blockedAt )) -lt "${BLOCKED_SECONDS:-600}" ]; then
  failed "a payment was not signed ($blocked since the door started): $why. $undo"
fi
if [ $(( now - at )) -gt "${STALE_SECONDS:-25}" ]; then
  failed "the door has not said how charter-core stands for $(( now - at )) s: is the door up? $undo" 2
elif [ $(( now - answered )) -gt "${STALE_SECONDS:-25}" ]; then
  if [ "$answered" = 0 ]; then for="since the door started"; else for="for $(( now - answered )) s"; fi
  failed "charter-core has given no right answer $for, so nothing is signed and paid leases will run out. $undo" 2
fi
finish "charter-core answered $(( now - answered )) s ago, no payment held back in the last $(( ${BLOCKED_SECONDS:-600} / 60 )) minutes"
