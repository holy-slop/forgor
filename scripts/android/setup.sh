#!/usr/bin/env bash
# Installs what the Android build and emulator need, on Debian x86_64, without touching the system's
# own Java:
#
#   ~/Android/jdk-17   Temurin JDK 17 (Debian 13 has no package for it)
#   ~/Android/Sdk      the Android SDK, only the packages used here; about 8 GB with the JDK
#
#   scripts/android/setup.sh                    # everything for builds and the API 35 emulator
#   scripts/android/setup.sh <sdk package>...   # only these SDK packages (emulator.sh start 24)
#
# Safe to run again, also after it was interrupted: everything is unpacked elsewhere and moved into
# place when complete, and what is already in place is left alone. sudo is used only for missing shared
# libraries and for access to /dev/kvm. The JDK and the command-line tools are checked against the
# checksums below; sdkmanager checks every package it downloads itself.
set -euo pipefail
source "$(dirname "$0")/env.sh"

JDK_URL='https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_x64_linux_hotspot_17.0.21.1_2.tar.gz'
JDK_SHA256=0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4

# Command-line tools 20.0. Later ones replace sdkmanager with a program that is downloaded on first use
# and reports usage data. Google publishes only a SHA-1, in dl.google.com/android/repository/repository2-3.xml.
TOOLS_URL=https://dl.google.com/android/repository/commandlinetools-linux-14742923_latest.zip
TOOLS_SHA1=48833c34b761c10cb20bcd16582129395d121b27

# Versions from node_modules/react-native/gradle/libs.versions.toml; CMake from its ReactAndroid build.
# The Android Gradle plugin uses the second, older build-tools and CMake for libraries that name none.
PACKAGES=(
  'platform-tools'
  'platforms;android-37.0'
  'build-tools;37.0.0'
  'build-tools;36.0.0'
  'cmake;3.30.5'
  'cmake;3.22.1'
  'ndk;27.1.12297006'
  'emulator'
  'system-images;android-35;google_apis;x86_64'
)
[ $# -eq 0 ] || PACKAGES=("$@")

[ "$(uname -sm)" = 'Linux x86_64' ] || die 'only Linux on x86_64 is supported'

lock_machine 'another setup, a build or an emulator start is running'
mkdir -p "$ANDROID_HOME"
rm -rf "$ANDROID_DIR"/.setup.* # left by a run that was killed
TMP="$(mktemp -d "$ANDROID_DIR/.setup.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

if [ ! -x "$JAVA_HOME/bin/java" ]; then
  echo '== JDK 17'
  curl -fsSL "$JDK_URL" -o "$TMP/jdk.tar.gz"
  echo "$JDK_SHA256  $TMP/jdk.tar.gz" | sha256sum -c --quiet
  mkdir "$TMP/jdk"
  tar -xzf "$TMP/jdk.tar.gz" -C "$TMP/jdk" --strip-components=1
  rm -rf "$JAVA_HOME" "$TMP/jdk.tar.gz"
  mv "$TMP/jdk" "$JAVA_HOME"
fi

if [ ! -x "$SDKMANAGER" ]; then
  echo '== Android command-line tools'
  curl -fsSL "$TOOLS_URL" -o "$TMP/tools.zip"
  echo "$TOOLS_SHA1  $TMP/tools.zip" | sha1sum -c --quiet
  unzip -q "$TMP/tools.zip" -d "$TMP"
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  rm -rf "$ANDROID_HOME/cmdline-tools/latest" "$TMP/tools.zip"
  mv "$TMP/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
fi

# One package at a time: each download is deleted before the next, which keeps the peak on disk low.
for package in "${PACKAGES[@]}"; do
  [ ! -f "$ANDROID_HOME/${package//;//}/package.xml" ] || continue
  echo "== $package"
  # `yes` dies of SIGPIPE when sdkmanager stops reading; only sdkmanager's own status counts.
  (set +o pipefail; yes | "$SDKMANAGER" --install "$package" >"$TMP/sdkmanager.log") ||
    { tail -n 20 "$TMP/sdkmanager.log" >&2; die "could not install $package"; }
done

if [ -x "$ANDROID_HOME/emulator/emulator" ]; then
  # The emulator brings most of its libraries; these are the ones it expects from the system.
  missing=()
  for package in libpulse0 libnss3 libxkbfile1 libx11-xcb1; do
    dpkg -s "$package" >/dev/null 2>&1 || missing+=("$package")
  done
  if [ ${#missing[@]} -gt 0 ]; then
    echo "== ${missing[*]} (sudo apt)"
    sudo apt-get install -y --no-install-recommends "${missing[@]}" >/dev/null
  fi

  if [ ! -w /dev/kvm ]; then
    echo '== access to /dev/kvm for this user (sudo udev rule)'
    [ -e /dev/kvm ] || die 'there is no /dev/kvm: the emulator needs hardware virtualisation'
    echo "KERNEL==\"kvm\", OWNER=\"$(id -un)\"" | sudo tee /etc/udev/rules.d/99-forgor-kvm.rules >/dev/null
    sudo udevadm control --reload
    sudo udevadm trigger --settle --name-match=/dev/kvm
    [ -w /dev/kvm ] || die '/dev/kvm is still not writable'
  fi
fi

echo "Ready. $(df -h --output=avail "$ANDROID_DIR" | tail -n 1 | tr -d ' ') free on this disk."
