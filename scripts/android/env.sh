# Shared by the scripts in this folder; sourced, never run.
# shellcheck shell=bash

ANDROID_DIR="$HOME/Android"
export ANDROID_HOME="$ANDROID_DIR/Sdk"
export ANDROID_USER_HOME="$HOME/.android"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
export JAVA_HOME="$ANDROID_DIR/jdk-17"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

# The Android project is the one these scripts belong to, wherever they are called from.
# shellcheck disable=SC2034
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

# The scripts drive this one emulator, never another device that happens to be connected.
export ANDROID_SERIAL=emulator-5554

SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"

die() {
  echo "$(basename "$0"): $*" >&2
  exit 1
}

need_sdk() {
  [ -x "$JAVA_HOME/bin/java" ] && [ -x "$ANDROID_HOME/platform-tools/adb" ] ||
    die "the Android tools are missing; run scripts/android/setup.sh first"
}

# Every adb call ends after ADB_TIMEOUT seconds (default 20), because adb waits for ever for a stuck
# emulator. Its server outlives the script, so it must not keep the lock (see lock_machine).
adb() {
  local status=0
  timeout --foreground -k 2 "${ADB_TIMEOUT:-20}" "$ANDROID_HOME/platform-tools/adb" "$@" 9>&- || status=$?
  # 124: ended by timeout; 137: it had to kill it.
  [[ $status != 124 && $status != 137 ]] || echo "adb gave no answer within ${ADB_TIMEOUT:-20} s: adb $*" >&2
  return $status
}

# The emulator from its first moment: the launcher `emulator` becomes qemu-system-* in the same process.
emulator_pids() {
  local pid status=1
  for pid in $(pgrep -u "$(id -u)" -f -- '-avd forgor-'); do
    case "$(readlink "/proc/$pid/exe")" in
      */emulator/emulator | */qemu-system-*) echo "$pid"; status=0 ;;
    esac
  done
  return $status
}

# `emulator.sh start` writes "<api> <pid>" here as its last step. An emulator without this record was
# left behind by a start that was killed, and is not prepared.
READY="$ANDROID_DIR/emulator.ready"

# Is a fully prepared emulator running (of this API level, if one is given)?
emulator_ready() {
  local api pid
  [ -f "$READY" ] && read -r api pid <"$READY" || return 1
  [ "$api" = "${1:-$api}" ] && emulator_pids | grep -x "$pid" >/dev/null
}

need_emulator() {
  emulator_ready || die 'no emulator is ready; start it with: scripts/android/emulator.sh start'
}

# Leads the app's Metro address, localhost:8081, to this machine. On an emulator a debug build looks
# at 10.0.2.2 instead, which `adb reverse` does not cover, unless this property names another host;
# only root may set it.
connect_metro() {
  adb shell su 0 setprop metro.host localhost &&
    adb reverse tcp:8081 "tcp:${FORGOR_METRO_PORT:-8200}" >/dev/null ||
    die 'could not connect the emulator to Metro'
}

# Gradle and the emulator don't fit in memory together. A build holds this lock from start to end,
# and so does `emulator.sh start` until the emulator is up. The lock goes when its holder exits, so
# long-lived children (Gradle's daemon, adb's server, the emulator) must be started with `9>&-`.
lock_machine() {
  mkdir -p "$ANDROID_DIR"
  exec 9>"$ANDROID_DIR/.forgor.lock"
  flock -n 9 || die "$1"
}
