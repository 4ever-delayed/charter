#!/bin/bash
# charter-core-check: is charter-core answering, did the door hold anything back for want of its yes, and has it differed
# from the door in shadow?
#
#   charter-core-check.sh [--alert | --watch]
#
# The door writes ${CHARTER_DOOR_DATA}/core-state.json every 10 s while a setting is on, and at each thing it held back
# (CoreState in src/door/core-shadow.ts), and core-differs.json at each difference seen in shadow (CoreDiffer). Two kinds of
# trouble, each with its own alert key, so one never mutes the other and each recovers on its own:
#   core         in charge: something was held back in the last BLOCKED_SECONDS (600), or the last right answer, or the
#                file itself, is older than STALE_SECONDS (25). At once for something held back, on the second failure in
#                a row for the rest, so a door that restarts says nothing. No file: not in charge, and all is well.
#   core-shadow  in shadow: a difference in that time, of any kind (kind 2: a tick the door's book allowed that kind 2
#                refuses; kinds 3 and 4: an answer other than the door's). At once.
# Every check runs, and the failures of one key are said together. --alert sends each key through charter-alert.sh.
# --watch does that every WATCH_SECONDS (15), for charter-core-watch.service. What to do: docs/ops.md, "charter-core in charge".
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
DIFFERS_FILE="${CHARTER_DOOR_DATA:-/root/charter-door/data}/core-differs.json"
here="$(cd "$(dirname "$0")" && pwd)"

if [ "${1:-}" = "--watch" ]; then
  while :; do
    "$here/charter-core-check.sh" --alert | grep -v '^ok' || true
    sleep "${WATCH_SECONDS:-15}"
  done
fi

alert=0; [ "${1:-}" = "--alert" ] && alert=1
now=$(date +%s)
undo="Undo: remove the CHARTER_CORE settings that are on from door.env and recreate charter-door"
bad=0

# report <key> <title> <message when all is well> [<fails in a row before an alert> <message>]...: one line, one alert.
report() {
  local key="$1" title="$2" fine="$3" after=9 msg=""
  shift 3
  while [ "$#" -ge 2 ]; do
    [ "$1" -lt "$after" ] && after="$1"
    msg="${msg:+$msg; }$2"
    shift 2
  done
  if [ -z "$msg" ]; then
    echo "ok: $fine"
    [ "$alert" = 1 ] && "$here/charter-alert.sh" "$key" ok "$title" "$fine"
    return 0
  fi
  echo "FAIL: $msg"
  [ "$alert" = 1 ] && FAIL_AFTER="$after" "$here/charter-alert.sh" "$key" fail "$title" "$msg"
  bad=1
}

# In shadow: the last difference seen, of any kind (core-differs.json).
shadow=()
differs="$(cat "$DIFFERS_FILE" 2>/dev/null)" && {
  read -r differAt differCount < <(jq -r '[((.at // 0) / 1000 | floor), (.count // 0)] | @tsv' <<<"$differs" 2>/dev/null)
  if [[ "${differAt:-}" =~ ^[0-9]+$ ]] && [ $(( now - differAt )) -lt "${BLOCKED_SECONDS:-600}" ]; then
    shadow+=(1 "charter-core in shadow differs from the door ($differCount since the door started): $(jq -r '.why // "" | .[0:300]' <<<"$differs"). Do not set that kind's setting to on before this is understood: docs/ops.md, \"charter-core in charge\"")
  fi
}
report core-shadow "Charter core: differences in shadow" "no difference in shadow in the last $(( ${BLOCKED_SECONDS:-600} / 60 )) minutes" ${shadow[@]+"${shadow[@]}"}

# In charge: core-state.json.
charge=()
title="Charter core: payments to hosts"
if ! state="$(cat "$FILE" 2>/dev/null)"; then
  report core "$title" "charter-core is not in charge"
  exit "$bad"
fi
read -r at answered blockedAt < <(jq -r '[.at, .answeredAt, .blockedAt] | map((. // 0) / 1000 | floor) | @tsv' <<<"$state" 2>/dev/null)
blocked=$(jq -r '.blocked // 0' <<<"$state" 2>/dev/null)
why=$(jq -r '.why // "" | .[0:300]' <<<"$state" 2>/dev/null)
what=$(jq -r '.what // "a payment was not signed" | .[0:100]' <<<"$state" 2>/dev/null)
if ! [[ "${at:-}" =~ ^[0-9]+$ && "${blocked:-}" =~ ^[0-9]+$ ]]; then
  report core "$title" "" 2 "$FILE does not parse"
  exit 1
fi
if [ $(( now - blockedAt )) -lt "${BLOCKED_SECONDS:-600}" ]; then
  charge+=(1 "$what ($blocked held back since the door started; the last: $why). $undo")
fi
if [ $(( now - at )) -gt "${STALE_SECONDS:-25}" ]; then
  charge+=(2 "the door has not said how charter-core stands for $(( now - at )) s: is the door up? $undo")
elif [ $(( now - answered )) -gt "${STALE_SECONDS:-25}" ]; then
  if [ "$answered" = 0 ]; then for="since the door started"; else for="for $(( now - answered )) s"; fi
  charge+=(2 "charter-core has given no right answer $for, so nothing is signed and paid leases will run out. $undo")
fi
report core "$title" "charter-core answered $(( now - answered )) s ago, nothing held back in the last $(( ${BLOCKED_SECONDS:-600} / 60 )) minutes" ${charge[@]+"${charge[@]}"}
exit "$bad"
