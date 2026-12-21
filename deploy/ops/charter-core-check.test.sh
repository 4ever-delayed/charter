#!/bin/bash
# Test for charter-core-check.sh against a scratch data folder; alerts are only logged.
#   bash deploy/ops/charter-core-check.test.sh      (needs jq)
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/data" "$T/state"
fails=0
run() { CHARTER_OPS_ENV=/nonexistent CHARTER_DOOR_DATA="$T/data" CHARTER_OPS_STATE="$T/state" "$here/charter-core-check.sh" --alert; }
# expect <exit> <text> <alert state> <name>
expect() {
  out="$(run)"; rc=$?; st="$(cat "$T/state/core.state" 2>/dev/null || echo none)"
  if [ "$rc" = "$1" ] && grep -q "$2" <<<"$out" && [ "$st" = "$3" ]; then echo "PASS $4"; else echo "FAIL $4: exit $rc, state $st: $out"; fails=1; fi
}
ago() { echo $(( ($(date +%s) - $1) * 1000 )); }
put() { echo "$1" > "$T/data/core-state.json"; }

expect 0 'not in charge' ok 'no file: not in charge'
put "{\"at\":$(ago 1),\"answeredAt\":$(ago 3),\"blocked\":0}"
expect 0 'answered' ok 'in charge and answering'
put "{\"at\":$(ago 1),\"answeredAt\":$(ago 60),\"blocked\":0}"
expect 1 'no right answer for 6' ok 'down: the first time says nothing'
expect 1 'no right answer for 6' fail 'down: the second time alerts'
put "{\"at\":$(ago 1),\"answeredAt\":$(ago 1),\"blocked\":0}"
expect 0 'answered' ok 'back: recovered'
put "{\"at\":$(ago 1),\"answeredAt\":$(ago 1),\"blocked\":2,\"blockedAt\":$(ago 2),\"why\":\"no answer for host ab\"}"
expect 1 '2 since the door started): no answer for host ab' fail 'a payment not signed alerts at once'
put "{\"at\":$(ago 1),\"answeredAt\":$(ago 1),\"blocked\":2,\"blockedAt\":$(ago 700)}"
expect 0 'answered' ok 'ten minutes later it is over'
put "{\"at\":$(ago 1),\"blocked\":0}"
expect 1 'since the door started' ok 'never answered'
put "{\"at\":$(ago 90),\"answeredAt\":$(ago 90),\"blocked\":0}"
expect 1 'is the door up' fail 'the door stopped writing'
put '{'
expect 1 'does not parse' fail 'an unreadable file'
rm "$T/data/core-state.json"
expect 0 'not in charge' ok 'taken out of charge: recovered'
echo "{\"at\":$(ago 2),\"count\":1,\"why\":\"host ab: no many\"}" > "$T/data/core-ranges.json"
expect 1 'kind 2 refuses a tick the door.s book allowed (1 since the door started): host ab: no many' fail 'ranges in shadow: a difference alerts at once'
echo "{\"at\":$(ago 700),\"count\":1,\"why\":\"host ab: no many\"}" > "$T/data/core-ranges.json"
expect 0 'not in charge' ok 'ten minutes later it is over'
# A ranges difference does not hide what core-state.json says: both are said, in one alert.
echo "{\"at\":$(ago 2),\"count\":3,\"why\":\"host ab: no many\"}" > "$T/data/core-ranges.json"
put "{\"at\":$(ago 1),\"answeredAt\":$(ago 1),\"blocked\":1,\"blockedAt\":$(ago 2),\"why\":\"no yes to a deposit of give 100000\"}"
expect 1 'kind 2 refuses a tick.*(3 since the door started).*; a payment was not signed (1 since the door started): no yes to a deposit' fail 'ranges and a payment not signed: both said'
put "{\"at\":$(ago 90),\"answeredAt\":$(ago 90),\"blocked\":0}"
out="$(run)"; grep -q 'kind 2 refuses' <<<"$out" && grep -q 'is the door up' <<<"$out" && echo "PASS ranges and the door not writing: both said" || { echo "FAIL ranges and the door not writing: $out"; fails=1; }
echo "{\"at\":$(ago 700),\"count\":3,\"why\":\"host ab: no many\"}" > "$T/data/core-ranges.json"
put "{\"at\":$(ago 1),\"answeredAt\":$(ago 1),\"blocked\":0}"
expect 0 'answered' ok 'all well again'
grep -c DOWN "$T/state/alerts.log" | grep -qx 5 || { echo "FAIL alerts sent: $(cat "$T/state/alerts.log")"; fails=1; }
if [ "$fails" = 0 ]; then echo ok; else echo FAILED; exit 1; fi
