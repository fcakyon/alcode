#!/usr/bin/env bash
# Installs a release APK on the running emulator and waits until its first screen shows text.
# Usage: fork-smoke-android.sh <apk> <directory for failure evidence>
set -euo pipefail
apk="$1"
evidence="$2"
package=com.akyonlabs.alcode

# On a slow runner System UI can hang, and its "isn't responding" popup would hide the app from the dump.
# This only stops new popups, so it runs before the slow install.
adb shell settings put global hide_error_dialogs 1
adb install -r "$apk"
adb logcat -c
adb shell am start -W -n "$package/com.t3tools.nitrotrial.MainActivity"

for _ in $(seq 30); do
  # The dump fails while the screen is still changing.
  screen="$(adb exec-out uiautomator dump /dev/tty 2>/dev/null || true)"
  # JavaScript draws every label, so any text from this package means the bundle ran.
  if grep -oE "text=\"[^\"]+\"[^>]*package=\"$package\"" <<<"$screen"; then
    echo "The app opened."
    exit 0
  fi
  adb shell pidof "$package" >/dev/null || break
  sleep 2
done

mkdir -p "$evidence"
adb exec-out screencap -p >"$evidence/screen.png" || true
adb logcat -d >"$evidence/logcat.txt" || true
adb logcat -d -b crash | tail -60
echo "::error::The app did not show its first screen."
exit 1
