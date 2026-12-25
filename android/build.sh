#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
SDK_ROOT="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$HOME/Android/Sdk}}"
if [ ! -d "$SDK_ROOT" ] && [ -d /tmp/android-sdk ]; then SDK_ROOT=/tmp/android-sdk; fi
if [ -z "${BUILD_TOOLS:-}" ]; then
  candidates="$(ls -d "$SDK_ROOT"/build-tools/* 2>/dev/null | sort -V || true)"
  if [ -z "$candidates" ]; then
    candidates="$(ls -d "$SDK_ROOT"/build-tools37-tmp/* "$SDK_ROOT"/build-tools-tmp/* 2>/dev/null | tac || true)"
  fi
  BUILD_TOOLS="$(printf '%s\n' "$candidates" | tail -1)"
fi
if [ -z "${ANDROID_JAR:-}" ]; then
  candidates="$(ls -d "$SDK_ROOT"/platforms/android-*/android.jar 2>/dev/null | sort -V || true)"
  if [ -z "$candidates" ]; then
    candidates="$(ls -d "$SDK_ROOT"/platform37-tmp/*/android.jar "$SDK_ROOT"/platform-tmp/*/android.jar 2>/dev/null | tac || true)"
  fi
  ANDROID_JAR="$(printf '%s\n' "$candidates" | tail -1)"
fi
OUT="${OUT:-DSH-Mobile.apk}"
if [ ! -x "$BUILD_TOOLS/aapt2" ] || [ ! -f "$ANDROID_JAR" ]; then
  echo "Android build tools not found under $SDK_ROOT" >&2
  exit 1
fi

ROOT="$(pwd)"
JAVAC="${JAVAC:-javac}"
KEYTOOL="${KEYTOOL:-keytool}"
JAVA_VERSION="$(java -version 2>&1 | sed -n 's/.*version "\([0-9.]*\).*/\1/p' | head -1)"
JAVA_MAJOR="${JAVA_VERSION%%.*}"
if [ "$JAVA_MAJOR" = "1" ]; then JAVA_MAJOR="$(printf '%s' "$JAVA_VERSION" | cut -d. -f2)"; fi
if [ -z "$JAVA_MAJOR" ] || [ "$JAVA_MAJOR" -lt 11 ]; then
  echo "Android Build-Tools require Java 11+ in PATH (JDK 17+ recommended)." >&2
  exit 1
fi
rm -rf build
mkdir -p build/classes build/dex build/gen
# Refresh bundled PWA assets from the shared source.
rm -rf assets/www
mkdir -p assets/www
mkdir -p assets/www res/drawable
cp -a ../dsh-oss-mobile/pwa/public/. assets/www/
# The PWA server may also host the downloadable APK; never bundle it inside itself.
rm -f assets/www/DSH-Mobile.apk
cp ../dsh-oss-mobile/pwa/public/icons/icon-512.png res/drawable/ic_launcher.png

"$BUILD_TOOLS/aapt2" compile --dir res -o build/compiled.zip
"$BUILD_TOOLS/aapt2" link -o build/base.apk -I "$ANDROID_JAR" --manifest AndroidManifest.xml -A assets --java build/gen build/compiled.zip

if "$JAVAC" -version 2>&1 | grep -q 'javac 1\.8'; then
  "$JAVAC" -source 1.8 -target 1.8 -bootclasspath "$ANDROID_JAR" -d build/classes \
    src/com/dsh/ossmobile/MainActivity.java build/gen/com/dsh/ossmobile/R.java
else
  "$JAVAC" --release 8 -classpath "$ANDROID_JAR" -d build/classes \
    src/com/dsh/ossmobile/MainActivity.java build/gen/com/dsh/ossmobile/R.java
fi

CLASSES=$(find build/classes -name '*.class')
"$BUILD_TOOLS/d8" --lib "$ANDROID_JAR" --min-api 24 --output build/dex $CLASSES

cp build/base.apk build/unsigned.apk
(cd build/dex && zip -q -j ../unsigned.apk classes.dex)
"$BUILD_TOOLS/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk

KEYSTORE="${KEYSTORE:-$ROOT/dshmobile-debug.keystore}"
if [ ! -f "$KEYSTORE" ]; then
  "$KEYTOOL" -genkeypair -keystore "$KEYSTORE" -alias dshmobile -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass dshmobile -keypass dshmobile -dname "CN=DSH Mobile, OU=Local, O=DSH"
fi
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass pass:dshmobile --key-pass pass:dshmobile \
  --out "$OUT" build/aligned.apk
"$BUILD_TOOLS/apksigner" verify --verbose "$OUT" | head -8
ls -lh "$OUT"
