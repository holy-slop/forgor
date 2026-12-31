#!/usr/bin/env bash
# Builds an APK into build/android/Forgor-<variant>.apk.
#
#   scripts/android/build.sh debug     # x86_64 only, loads the JavaScript from Metro
#   scripts/android/build.sh release   # the three ABIs we ship, JavaScript included, debug-signed
#
#   FORGOR_ABIS=x86_64 scripts/android/build.sh release   # quicker, for the emulator only
#
# Stops the emulator itself if it is running: it does not fit in memory beside Gradle (see
# lock_machine in env.sh). Generates android/ again when something it is made from has changed.
set -euo pipefail
source "$(dirname "$0")/env.sh"

case "${1-}" in
  debug) TASK=assembleDebug ABIS=x86_64 ;;
  release) TASK=assembleRelease ABIS=armeabi-v7a,arm64-v8a,x86_64 ;;
  *) die 'usage: build.sh debug|release' ;;
esac
VARIANT=$1
ABIS="${FORGOR_ABIS:-$ABIS}"

need_sdk
lock_machine 'another build or an emulator start is running; try again when it is done'
if emulator_pids >/dev/null; then
  echo '== stopping the emulator: it does not fit in memory beside Gradle'
  "$(dirname "$0")/emulator.sh" stop 9>&-
fi

# A full disk breaks Gradle's caches in ways that are hard to read. The first debug build needs 5 GB,
# the first release build 2.5 GB more, later ones very little; the emulator refuses to start below about 2 GB.
free_mb=$(df -m --output=avail "$ROOT" | tail -n 1)
[ "$free_mb" -ge 1024 ] ||
  die "only $free_mb MB of disk left. Safe to delete: android/, node_modules/*/android/{build,.cxx}, ~/.gradle/caches, ~/.npm/_cacache"

cd "$ROOT"
[ -d node_modules ] || die 'node_modules is missing; run npm ci'

# What prebuild reads: the config, the config plugins (ours and those of the installed packages), the
# images named in app.json, the variant (app.config.js), and whether to sign with our own key
# (plugins/withReleaseSigning.js). By name and content, so that a renamed file counts too.
STAMP=android/.forgor-prebuild
sources=(app.json app.config.js package-lock.json assets)
[ ! -d plugins ] || sources+=(plugins)
inputs="$(find "${sources[@]}" -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum)${FORGOR_KEYSTORE:+ signed}${APP_VARIANT:+ $APP_VARIANT}"
if [ "$(cat "$STAMP" 2>/dev/null)" != "$inputs" ]; then
  echo '== expo prebuild'
  CI=1 EXPO_NO_GIT_STATUS=1 npx expo prebuild --platform android --no-install --clean 9>&-
  # Ten seconds without data is too little for the first download of Gradle itself.
  sed -i 's/^networkTimeout=.*/networkTimeout=60000/' android/gradle/wrapper/gradle-wrapper.properties
  echo "$inputs" >"$STAMP"
fi

# One JVM below 4 GB: 2.5 GB of heap and 768 MB of classes, with the Kotlin compiler inside it. The
# C++ compilers come on top; a full build was measured to need about 4.5 GB in all.
echo "== gradle $TASK ($ABIS)"
cd android
./gradlew ":app:$TASK" \
  --build-cache --parallel --max-workers=4 --console=plain --warning-mode=none \
  -Dorg.gradle.jvmargs='-Xmx2560m -XX:MaxMetaspaceSize=768m -XX:+UseParallelGC -Dfile.encoding=UTF-8' \
  -Dorg.gradle.daemon.idletimeout=600000 \
  -Pkotlin.compiler.execution.strategy=in-process \
  -PreactNativeArchitectures="$ABIS" 9>&-

mkdir -p "$ROOT/build/android"
cp "app/build/outputs/apk/$VARIANT/app-$VARIANT.apk" "$ROOT/build/android/Forgor-$VARIANT.apk"
echo "build/android/Forgor-$VARIANT.apk ($(du -h "$ROOT/build/android/Forgor-$VARIANT.apk" | cut -f1))"
