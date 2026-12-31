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
# idle Gradle daemon first. A start that fails or is interrupted stops its emulator again, and an
# unfinished snapshot is never used. API 24's image is downloaded the first time it is started.
#
# The app's Metro address (localhost:8081) leads to port 8200 on this machine; FORGOR_METRO_PORT
# changes that.
#
# The emulator runs in a systemd scope of its own, where systemd offers one. Otherwise it would belong
# to the service this shell runs in, and if the kernel ended it for lack of memory, systemd could
# restart that service with everything else in it.
set -euo pipefail
source "$(dirname "$0")/env.sh"

LOG="$ANDROID_DIR/emulator.log"
SNAPSHOT=forgor-ready
SETTLE_TIMEOUT=600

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

# While `start` runs, $! is the emulator it launched.
emulator_alive() {
  { [ -n "${!-}" ] && kill -0 "$!" 2>/dev/null; } || emulator_pids >/dev/null
}

# Sets SCOPE to the command that puts what follows it into a scope of its own; empty if systemd can't.
# The command becomes what it starts, in the same process, so $! stays the emulator.
find_scope() {
  SCOPE=(systemd-run --user --scope --quiet --property=OOMPolicy=continue)
  "${SCOPE[@]}" true 2>/dev/null || SCOPE=()
}

wait_for_boot() {
  local deadline=$((SECONDS + $1))
  until [ "$(ADB_TIMEOUT=5 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] &&
    ADB_TIMEOUT=5 adb shell pm path android >/dev/null 2>&1; do
    emulator_alive || { tail -n 20 "$LOG" >&2; die "the emulator stopped; full log: $LOG"; }
    [ $SECONDS -lt $deadline ] || die "Android did not answer within $1 s; log: $LOG. If it stays like this: emulator.sh stop"
    sleep 1
  done
}

start() {
  local api=${1:-35} avd out
  case "$api" in 35 | 24) ;; *) usage ;; esac
  need_sdk
  if [ ! -f "$ANDROID_HOME/$(image_dir "$api")/package.xml" ]; then
    "$(dirname "$0")/setup.sh" "system-images;android-$api;google_apis;x86_64"
  fi
  lock_machine 'a build or another start is running; try again when it is done'
  out="$(adb start-server 2>&1)" || die "adb's server does not start: $out"

  if emulator_ready "$api"; then
    wait_for_boot 60
    connect_metro
    echo "API $api is already running."
    return
  fi
  if emulator_pids >/dev/null; then
    emulator_ready || echo '== the running emulator was never fully prepared; starting over'
    stop
  fi
  # An idle daemon keeps its heap; the lock says no build of ours is using it.
  if pkill -u "$(id -u)" -f org.gradle.launcher.daemon.bootstrap.GradleDaemon; then
    echo '== ended the idle Gradle daemon to free its memory'
    sleep 2
  fi

  avd="$ANDROID_AVD_HOME/forgor-$api.avd"
  local args=(-avd "forgor-$api" -port 5554 -no-window -no-audio -no-boot-anim -no-metrics
    -gpu swiftshader_indirect -no-snapshot-save)
  local first=
  # `prepared` is written after the snapshot, so a device without it is unfinished and made again.
  if [ -f "$avd/prepared" ]; then
    args+=(-snapshot "$SNAPSHOT" -force-snapshot-load)
  else
    first=1
    rm -rf "$avd"
    write_avd "$api"
    args+=(-no-snapshot-load)
    echo '== first start: booting Android and saving a snapshot'
  fi

  local SCOPE
  find_scope
  [ ${#SCOPE[@]} -eq 0 ] || SCOPE+=(--unit="forgor-emulator-$$" --)

  # From here on a start that fails or is interrupted takes the emulator down with it.
  rm -f "$READY"
  trap abandon EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # Compressed, the snapshot takes about 1.3 GB of disk instead of 2.5 GB.
  ANDROID_SNAPSHOT_COMPRESS=1 setsid nohup "${SCOPE[@]}" "$ANDROID_HOME/emulator/emulator" "${args[@]}" >"$LOG" 2>&1 </dev/null 9>&- &
  wait_for_boot 300
  if [ -n "$first" ]; then
    prepare_device
    save_snapshot "$avd"
  fi
  connect_metro
  echo "$api $!" >"$READY"
  trap - EXIT HUP INT TERM
  echo "API $api is ready."
}

abandon() {
  local status=$?
  # The emulator has to go even if nobody reads our messages any more.
  set +e
  trap '' HUP INT TERM PIPE
  { true >&2; } 2>/dev/null || exec 2>/dev/null
  echo '== the start did not finish; stopping the emulator' >&2
  stop >&2 || true
  exit $status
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
    input keyevent KEYCODE_HOME' || die 'could not prepare Android for the snapshot'
  # Android goes on installing and optimising for minutes after it says it has booted. A snapshot
  # taken then resumes into that work, and "System UI isn't responding" covers the app.
  local deadline=$((SECONDS + SETTLE_TIMEOUT)) load
  while load="$(adb shell cat /proc/loadavg)" || load=unknown; [[ "$load" != 0.* ]]; do
    emulator_alive || die "the emulator stopped; log: $LOG"
    [ $SECONDS -lt $deadline ] ||
      die "Android was still busy after $SETTLE_TIMEOUT s (load: $load), so no snapshot was saved. Is this machine busy? Try again."
    sleep 3
  done
}

save_snapshot() {
  local out
  # The console answers "KO: <reason>" with exit status 0.
  out="$(ADB_TIMEOUT=180 adb emu avd snapshot save "$SNAPSHOT" 2>&1)" && [[ "$out" != *KO* ]] &&
    [ -f "$1/snapshots/$SNAPSHOT/snapshot.pb" ] || die "saving the snapshot failed: $out; log: $LOG"
  touch "$1/prepared"
}

stop() {
  rm -f "$READY"
  emulator_alive || { echo 'No emulator is running.'; return; }
  # Before it has a console, only a signal reaches it.
  ADB_TIMEOUT=5 adb emu kill >/dev/null 2>&1 || signal_emulator TERM
  local i
  for ((i = 0; i < 40; i++)); do
    emulator_alive || { echo 'Emulator stopped.'; return; }
    sleep 0.5
  done
  signal_emulator KILL
  sleep 1
  ! emulator_alive || die 'the emulator cannot be stopped'
  echo 'Emulator killed: it did not stop by itself.'
}

signal_emulator() {
  # shellcheck disable=SC2046
  kill "-$1" ${!-} $(emulator_pids) 2>/dev/null || true
}

case "${1-}" in
  start) start "${2-}" ;;
  stop) need_sdk; stop ;;
  install)
    [ -f "${2-}" ] || die "no such APK: ${2-}"
    need_sdk
    need_emulator
    wait_for_boot 60
    ADB_TIMEOUT=120 adb install -r "$2"
    connect_metro
    ;;
  *) usage ;;
esac
