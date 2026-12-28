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

emulator_pids() { pgrep -u "$(id -u)" -f 'qemu-system.* -avd forgor-'; }

# Gradle and the emulator don't fit in memory together. A build holds this lock from start to end,
# and so does `emulator.sh start` until the emulator is up. The lock goes when its holder exits, so
# long-lived children (Gradle's daemon, adb, the emulator) must be started with `9>&-`.
lock_machine() {
  mkdir -p "$ANDROID_DIR"
  exec 9>"$ANDROID_DIR/.forgor.lock"
  flock -n 9 || die "$1"
}
