#!/usr/bin/env bash
# Checks what a host may say in CHARTER_RATTLE, on the host itself and in the sandbox its renters get.
#
#   deploy/rattle/check.sh run <program>    a compiled Rattle program that copies stdin to stdout
#   deploy/rattle/check.sh prove            the charter-job-rattle image, with no network
#
# Passing is the condition for setting the word. It opens no lease and pays nothing.
set -euo pipefail

die() { echo "check: FAILED: $*" >&2; exit 1; }
box=(docker run --rm -i --runtime "${CHARTER_RUNTIME:-runsc}" --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges --pids-limit 1024)
[ "$(uname -m)" = x86_64 ] || die "Rattle programs are x86-64 only"
grep -qw avx2 /proc/cpuinfo || die "this CPU has no AVX2"

case ${1:-} in
  run)
    program=$(realpath "${2:?usage: check.sh run <program>}")
    got=$(echo hello | "${box[@]}" --memory 1024m --cpus 1 --entrypoint /program \
      -v "$program:/program:ro" "${CHARTER_HOME_IMAGE:-charter-home}") || die "the program did not run in a home's sandbox"
    [ "$got" = hello ] || die "the program answered '$got'"
    ;;
  prove)
    out=$(mktemp -d)
    trap 'rm -rf "$out"' EXIT
    chmod 777 "$out"
    # job <what is expected> <main.rt>: the second crate claims something false and must not be called proved.
    job() {
      rm -f "$out"/*
      "${box[@]}" --memory "${CHARTER_MEMORY_MIB:-16384}m" --memory-swap "${CHARTER_MEMORY_MIB:-16384}m" \
        --cpus "${CHARTER_CPU:-8}" --tmpfs /tmp:size=4g,exec -v "$out:/out" -e PROVE=1 \
        -e "FILES=$(python3 -c 'import json, sys; print(json.dumps({"src/main.rt": sys.argv[1]}))' "$2")" \
        charter-job-rattle || die "the job wrapper failed: $(cat "$out/error.txt" 2>/dev/null)"
      status=$(python3 -c 'import json, sys; r = json.load(open(sys.argv[1])); print(r["status"]); print(r["log"], file=sys.stderr)' "$out/result.json")
      [ "$status" = "$1" ] || die "expected $1, the job said $status"
    }
    job proved 'fn main() {}'
    job failed 'fn two() -> u8
    ensures { result ≡ 3 }
{
    2
}

fn main() {
    two();
}'
    ;;
  *) die "usage: check.sh run <program> | prove" ;;
esac
echo "check: $1 passed"
