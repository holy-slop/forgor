#!/usr/bin/env bash
# The Android emulator on this machine: no window, no sound, software graphics, one at a time.
#
#   scripts/android/emulator.sh start [35|24]   # wait until it is ready for the app
#   scripts/android/emulator.sh stop
#   scripts/android/emulator.sh install <apk>
#
# The first start of an API level boots Android fully and saves a snapshot; later starts resume that
# snapshot in seconds. So every start gives the same clean device, without the app: data survives
# only until `stop` (and build.sh stops the emulator). `start` won't run beside a build and ends an
# idle Gradle daemon first. API 24's image is downloaded the first time it is started.
#
# The app's Metro address (localhost:8081) leads to port 8200 on this machine; FORGOR_METRO_PORT
# changes that.
set -euo pipefail
source "$(dirname "$0")/env.sh"

LOG="$ANDROID_DIR/emulator.log"
SNAPSHOT=forgor-ready

usage() { die 'usage: emulator.sh start [35|24] | stop | install <apk>'; }

image_dir() { echo "system-images/android-$1/google_apis/x86_64"; }

# 720×1600 at 280 dpi is as large in dp as a Pixel (411×914) with under half the pixels, which is
# what counts when the processor draws them.
write_avd() {
  local api=$1 dir="$ANDROID_AVD_HOME/forgor-$1.avd"
  mkdir -p "$dir"
  cat >"$ANDROID_AVD_HOME/forgor-$api.ini" <<INI
avd.ini.encoding=UTF-8
path=$dir
target=android-$api
INI
  cat >"$dir/config.ini" <<INI
AvdId=forgor-$api
avd.ini.encoding=UTF-8
abi.type=x86_64
hw.cpu.arch=x86_64
hw.cpu.ncore=4
hw.ramSize=2048
vm.heapSize=256
disk.dataPartition.size=6G
image.sysdir.1=$(image_dir "$api")/
tag.id=google_apis
hw.lcd.width=720
hw.lcd.height=1600
hw.lcd.density=280
hw.keyboard=no
hw.mainKeys=no
hw.sdCard=no
hw.camera.back=none
hw.camera.front=none
hw.gpu.enabled=yes
hw.gpu.mode=swiftshader_indirect
INI
  # The emulator insists on 7.4 GB of free disk to create this partition, though it stays sparse and
  # holds about 1 GB. It takes one that exists, so make it here the way the emulator would.
  truncate -s 6G "$dir/userdata-qemu.img"
  "$ANDROID_HOME/platform-tools/mke2fs" -q -t ext4 "$dir/userdata-qemu.img"
}

wait_for_boot() {
  local deadline=$((SECONDS + $1))
  until [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] &&
    adb shell pm path android >/dev/null 2>&1; do
    emulator_pids >/dev/null || { tail -n 20 "$LOG" >&2; die "the emulator stopped; full log: $LOG"; }
    [ $SECONDS -lt $deadline ] || die "Android did not start within $1 s; log: $LOG"
    sleep 1
  done
}

# On an emulator a debug build looks for Metro at 10.0.2.2, which `adb reverse` does not cover, unless
# this property names another host. Only root may set it.
connect_metro() {
  adb shell su 0 setprop metro.host localhost
  adb reverse tcp:8081 "tcp:${FORGOR_METRO_PORT:-8200}" >/dev/null
}

start() {
  local api=${1:-35} snapshots
  case "$api" in 35 | 24) ;; *) usage ;; esac
  need_sdk
  if [ ! -f "$ANDROID_HOME/$(image_dir "$api")/package.xml" ]; then
    "$(dirname "$0")/setup.sh" "system-images;android-$api;google_apis;x86_64"
  fi
  lock_machine 'a build or another start is running; try again when it is done'

  if emulator_pids >/dev/null; then
    if pgrep -u "$(id -u)" -f "qemu-system.* -avd forgor-$api " >/dev/null; then
      wait_for_boot 180
      connect_metro
      echo "API $api is already running."
      return
    fi
    stop
  fi
  # An idle daemon keeps its heap; the lock says no build of ours is using it.
  if pkill -u "$(id -u)" -f org.gradle.launcher.daemon.bootstrap.GradleDaemon; then
    echo '== ended the idle Gradle daemon to free its memory'
    sleep 2
  fi

  snapshots="$ANDROID_AVD_HOME/forgor-$api.avd/snapshots"
  local args=(-avd "forgor-$api" -port 5554 -no-window -no-audio -no-boot-anim -no-metrics
    -gpu swiftshader_indirect -no-snapshot-save)
  local first=
  # snapshot.pb is written last, so a snapshot without it was interrupted.
  if [ -f "$snapshots/$SNAPSHOT/snapshot.pb" ]; then
    args+=(-snapshot "$SNAPSHOT")
  else
    first=1
    rm -rf "$ANDROID_AVD_HOME/forgor-$api.avd"
    write_avd "$api"
    args+=(-no-snapshot-load)
    echo '== first start: booting Android and saving a snapshot'
  fi

  adb start-server 9>&- 2>/dev/null
  # Compressed, the snapshot takes about 1.3 GB of disk instead of 2.5 GB.
  ANDROID_SNAPSHOT_COMPRESS=1 setsid nohup "$ANDROID_HOME/emulator/emulator" "${args[@]}" >"$LOG" 2>&1 </dev/null 9>&- &
  sleep 1
  wait_for_boot 300
  if [ -n "$first" ]; then
    prepare_device
    adb emu avd snapshot save "$SNAPSHOT" >/dev/null
    [ -f "$snapshots/$SNAPSHOT/snapshot.pb" ] || die "saving the snapshot failed; log: $LOG"
  fi
  connect_metro
  echo "API $api is ready."
}

# What the snapshot holds: no system animations (they slow every look-up in ui.sh down), and the
# on-screen keyboard shown although adb counts as a hardware one.
prepare_device() {
  adb shell 'settings put global window_animation_scale 0
    settings put global transition_animation_scale 0
    settings put global animator_duration_scale 0
    settings put secure show_ime_with_hard_keyboard 1
    settings put system screen_off_timeout 2147483647
    svc power stayon true
    wm dismiss-keyguard 2>/dev/null
    input keyevent KEYCODE_HOME'
  # Android goes on installing and optimising for minutes after it says it has booted. A snapshot
  # taken then resumes into that work, and "System UI isn't responding" covers the app.
  local deadline=$((SECONDS + 360))
  until [ "$(adb shell cut -d. -f1 /proc/loadavg)" -lt 1 ] || [ $SECONDS -ge $deadline ]; do sleep 3; done
}

stop() {
  emulator_pids >/dev/null || { echo 'No emulator is running.'; return; }
  adb emu kill >/dev/null 2>&1 || true
  local i
  for ((i = 0; i < 40; i++)); do
    emulator_pids >/dev/null || { echo 'Emulator stopped.'; return; }
    sleep 0.5
  done
  emulator_pids | xargs -r kill -9
  echo 'Emulator killed: it did not stop by itself.'
}

case "${1-}" in
  start) start "${2-}" ;;
  stop) need_sdk; stop ;;
  install)
    [ -f "${2-}" ] || die "no such APK: ${2-}"
    need_sdk
    emulator_pids >/dev/null || die 'no emulator is running; start it with: emulator.sh start'
    wait_for_boot 60
    adb install -r "$2"
    connect_metro
    ;;
  *) usage ;;
esac
