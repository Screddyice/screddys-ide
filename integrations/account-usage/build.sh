#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
dest="${1:?pass an absolute output directory}"
[[ "$dest" = /* ]] || exit 2
mkdir -p "$dest"
app="$dest/Account Usage.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp Info.plist "$app/Contents/"
cp Resources/* "$app/Contents/Resources/"
xcrun swiftc Usage.swift OutputRate.swift MonitorRollup.swift ReadingsTests.swift -o "$dest/ReadingsTests"
"$dest/ReadingsTests"
xcrun swiftc -O Usage.swift OutputRate.swift MonitorRollup.swift Panel.swift main.swift -o "$app/Contents/MacOS/AccountUsage"
codesign --force -s - "$app"
codesign --verify --strict "$app"
