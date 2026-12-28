#!/usr/bin/env bash
# Drives the app on the emulator by testID, and takes pictures of it.
#
#   ui.sh launch                                  # start the app afresh (its data stays); waits for Metro
#   ui.sh wait <testID> [seconds]                 # until it is on screen (default 10)
#   ui.sh tap <testID>
#   ui.sh longpress <testID>
#   ui.sh text <testID> <text>                    # tap it, then type (ASCII, one line)
#   ui.sh swipe <testID> left|right|up|down [px]  # the finger's direction, starting on the element
#   ui.sh shot <file.png>
#   ui.sh record <file.mp4> [seconds]             # default 10, at most 180; with animations on
#   ui.sh font <scale>                            # 1.0 is normal, 2.0 the largest
#   ui.sh dark on|off
#
# An element that isn't on screen in time (5 s for all but `wait`; UI_TIMEOUT changes it) ends the
# script with status 1 and a list of the testIDs that are. If several share a testID, the first one
# is used and a note says so.
#
# How it finds them: `@expo/ui`'s testID() modifier sets Compose's testTag with
# testTagsAsResourceId, and React Native treats its own views alike, so a testID is a resource id in
# `uiautomator dump`. That needs nothing from the app and works in release builds too.
#
# For anything else use ~/Android/Sdk/platform-tools/adb, e.g. Return: adb shell input keyevent ENTER
set -euo pipefail
source "$(dirname "$0")/env.sh"

APP="$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["expo"]["android"]["package"])' "$ROOT/app.json")"

usage() {
  sed -n '3,/^#   ui.sh dark/s/^#\( \{3\}\)\{0,1\}//p' "$0" >&2
  exit 2
}

# Reads a dump. Status 0: prints "left top right bottom" of the testID. Status 1: it isn't there,
# prints the testIDs that are. Status 2: there was no dump to read.
FIND='
import re, sys
import xml.etree.ElementTree as ET
wanted = sys.argv[1]
try:
    nodes = ET.fromstring(sys.stdin.buffer.read()).iter("node")
except ET.ParseError:
    sys.exit(2)
found, others = [], []
for node in nodes:
    name = node.get("resource-id")
    left, top, right, bottom = map(int, re.findall(r"-?\d+", node.get("bounds")))
    if not name or right <= left or bottom <= top:
        continue
    if name == wanted:
        found.append((left, top, right, bottom))
    elif ":id/" not in name:  # Android own ids: "android:id/content"
        others.append(name)
if not found:
    print(", ".join(dict.fromkeys(others)) or "none")
    sys.exit(1)
if len(found) > 1:
    print(f"ui.sh: {len(found)} elements have the testID {wanted}; using the first", file=sys.stderr)
print(*found[0])
'

# Sets LEFT, TOP, RIGHT, BOTTOM, X and Y (its centre), waiting up to $2 seconds for the element.
find_id() {
  local id=$1 deadline=$((SECONDS + $2)) out status limit
  while :; do
    # A dump takes about 2 s, and up to 10 s when Android waits for the screen to stand still.
    limit=$((deadline - SECONDS))
    limit=$((limit < 5 ? 5 : limit > 12 ? 12 : limit))
    # Android refuses to dump a screen that keeps moving; the next round tries again.
    status=0
    out="$(ADB_TIMEOUT=$limit adb exec-out 'f=/data/local/tmp/ui.xml; rm -f $f; uiautomator dump $f >/dev/null 2>&1; cat $f 2>/dev/null' 2>/dev/null |
      python3 -I -c "$FIND" "$id")" || status=$?
    [ $status -ne 0 ] || break
    if [ $SECONDS -ge $deadline ]; then
      [ $status -eq 1 ] || die "looking for $id: the screen can't be read (it keeps moving, or the emulator is stuck)"
      die "$id is not on screen. On screen: $out"
    fi
    sleep 0.3
  done
  read -r LEFT TOP RIGHT BOTTOM <<<"$out"
  X=$(((LEFT + RIGHT) / 2)) Y=$(((TOP + BOTTOM) / 2))
}

# All three system animation scales: 1 is normal, 0 (as emulator.sh leaves them) is off.
animations() {
  adb shell "settings put global window_animation_scale $1
    settings put global transition_animation_scale $1
    settings put global animator_duration_scale $1"
}

command=${1-}
[ -n "$command" ] || usage
shift
need_sdk
need_emulator
UI_TIMEOUT=${UI_TIMEOUT:-5}

case "$command" in
  launch)
    adb shell pm path "$APP" >/dev/null || die 'the app is not installed: emulator.sh install <apk>'
    # Only a debug build, which run-as accepts, needs Metro. Without it the app stays on an error screen.
    debug="$(adb shell "run-as $APP true >/dev/null 2>&1 && echo yes || echo no")"
    if [ "$debug" = yes ]; then
      port=${FORGOR_METRO_PORT:-8200} deadline=$((SECONDS + 30))
      until curl -fsm 2 "http://localhost:$port/status" >/dev/null 2>&1; do
        [ $SECONDS -lt $deadline ] || die "Metro is not running; start it with: npx expo start --port $port"
        sleep 0.5
      done
      connect_metro # the connection is lost whenever adb's server restarts
    fi
    ADB_TIMEOUT=60 adb shell "am force-stop $APP; am start -W -n $APP/.MainActivity" >/dev/null
    ;;
  wait)
    [ $# -ge 1 ] || usage
    find_id "$1" "${2:-10}"
    ;;
  tap)
    [ $# -eq 1 ] || usage
    find_id "$1" "$UI_TIMEOUT"
    adb shell input tap $X $Y
    ;;
  longpress)
    [ $# -eq 1 ] || usage
    find_id "$1" "$UI_TIMEOUT"
    adb shell input swipe $X $Y $X $Y 800
    ;;
  text)
    [ $# -eq 2 ] || usage
    # `input text` knows only what the hardware keyboard has, and reads "%s" as a space.
    [[ "$2" != *[^\ -~]* ]] || die 'text: only printable ASCII on one line can be typed'
    [[ "$2" != *%s* ]] || die 'text: Android types "%s" as a space'
    find_id "$1" "$UI_TIMEOUT"
    adb shell input tap $X $Y
    sleep 0.5 # until the field has focus
    adb shell input text "'${2//\'/\'\\\'\'}'"
    ;;
  swipe)
    [ $# -ge 2 ] || usage
    find_id "$1" "$UI_TIMEOUT"
    case "$2" in
      left | right) distance=${3:-$(((RIGHT - LEFT) * 6 / 10))} ;;
      up | down) distance=${3:-$(((BOTTOM - TOP) * 6 / 10))} ;;
      *) usage ;;
    esac
    # Start off-centre, so that the default stays on the element and away from the screen's edges,
    # where Android takes a swipe for Back.
    case "$2" in
      left) X=$((LEFT + (RIGHT - LEFT) * 8 / 10)) X2=$((X - distance)) Y2=$Y ;;
      right) X=$((LEFT + (RIGHT - LEFT) * 2 / 10)) X2=$((X + distance)) Y2=$Y ;;
      up) Y=$((TOP + (BOTTOM - TOP) * 8 / 10)) X2=$X Y2=$((Y - distance)) ;;
      down) Y=$((TOP + (BOTTOM - TOP) * 2 / 10)) X2=$X Y2=$((Y + distance)) ;;
    esac
    adb shell input swipe $X $Y $X2 $Y2 300
    ;;
  shot)
    [ $# -eq 1 ] || usage
    adb exec-out screencap -p >"$1"
    [ -s "$1" ] || die 'the emulator returned no picture'
    ;;
  record)
    [ $# -ge 1 ] || usage
    [[ "${2:-10}" =~ ^[1-9][0-9]*$ ]] && [ "${2:-10}" -le 180 ] || die 'record: 1 to 180 seconds'
    trap 'adb shell "pkill -INT screenrecord; rm -f /data/local/tmp/ui.mp4"; animations 0' EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM
    animations 1
    # In the background, because bash runs a trap only between commands and during `wait`.
    ADB_TIMEOUT=$((${2:-10} + 15)) adb shell screenrecord --time-limit "${2:-10}" /data/local/tmp/ui.mp4 &
    wait $!
    ADB_TIMEOUT=60 adb pull /data/local/tmp/ui.mp4 "$1" >/dev/null
    ;;
  font)
    [ $# -eq 1 ] || usage
    adb shell settings put system font_scale "$1"
    ;;
  dark)
    case "${1-}" in
      on) night=yes ;;
      off) night=no ;;
      *) usage ;;
    esac
    [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" -ge 29 ] || die 'this Android version has no dark theme'
    adb shell cmd uimode night $night >/dev/null
    ;;
  *) usage ;;
esac
