#!/bin/bash
TEXT="$1"
if [ -z "$TEXT" ]; then
  echo "Usage: ./type.sh 'text to type'"
  exit 1
fi
# Clean text and replace spaces with %s for ADB compat
CLEAN_TEXT="${TEXT// /%s}"
/Users/pradeep/Library/Android/sdk/platform-tools/adb shell input text "$CLEAN_TEXT"
echo "✅ Injected '$TEXT' into Emulator"
