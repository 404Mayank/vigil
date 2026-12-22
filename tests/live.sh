#!/usr/bin/env bash
# Checks vigil-hold against the running niri. Keep hands off the keyboard for ~30 s,
# with the caffeine button off and every Claude session idle.
cd "$(dirname "$0")/../build" || exit 1
# A state folder of its own, so the real on/off switch stays put.
export XDG_STATE_HOME=$(mktemp -d); log=$XDG_STATE_HOME/log; trap 'rm -r "$XDG_STATE_HOME"; kill $(jobs -p) 2>/dev/null' EXIT

# watch SECONDS: does a fresh 2 s idle timer fire within SECONDS?
watch() { timeout "$1" ./idle-probe >"$log"; grep -q '^input-only idle' "$log" || { echo "SKIP: input seen, rerun"; exit 2; }; grep -q '^normal idle' "$log"; }
hold() { ../scripts/vigil hold < <(exec sleep 60) >/dev/null & }
fail() { echo "FAIL: $1"; exit 1; }

watch 3 || fail "idle is already inhibited (caffeine button, video, or a busy Claude session)"
hold; a=$!; hold; b=$!; sleep 0.5
watch 3 && fail "helper does not inhibit"
../scripts/vigil off >/dev/null; sleep 0.5
watch 3 || fail "off does not release running helpers"
../scripts/vigil on >/dev/null; sleep 0.5
watch 3 && fail "on does not make running helpers hold again"
kill -9 $a; sleep 0.5
watch 3 && fail "one of two helpers ending released both"
timeout 6 ./idle-probe >"$log" & sleep 1; kill -9 $b; sleep 1.5
grep -q '^normal idle' "$log" && fail "timer did not restart from zero on release"
sleep 1.5
grep -q '^normal idle' "$log" || fail "still inhibited after a kill -9"
echo "PASS"
