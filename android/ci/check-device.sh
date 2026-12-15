#!/usr/bin/env bash
set -eu -o pipefail
mkdir -p screenshots
trap 'adb pull /sdcard/Android/data/com.qili.caldav.debug/files/screens/. screenshots/ || true' EXIT
adb install -g android/app/build/outputs/apk/debug/app-debug.apk
adb install -g android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am start -W -n com.qili.caldav.debug/com.qili.caldav.MainActivity
sleep 3
adb exec-out screencap -p > screenshots/login.png
adb shell pidof com.qili.caldav.debug || { adb logcat -b crash -d; exit 1; }
adb shell am instrument -w -r com.qili.caldav.debug.test/androidx.test.runner.AndroidJUnitRunner | tee screenshots/instrument.txt
grep -Eq 'OK \([1-9][0-9]* tests?\)' screenshots/instrument.txt
