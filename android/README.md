# MercadoTrack for Android

Open this directory in Android Studio with JDK 17, Android SDK Platform 35
and Build Tools 35.0.0. Select a device or emulator running Android 8.0
(API 26) or later and press Run.

From this directory with `ANDROID_HOME` set to the SDK:

```sh
./gradlew assembleDebug lintDebug
./gradlew installDebug
```

On Windows use `gradlew.bat`. The debug APK is in `build/outputs/apk/debug/`.

This standalone scaffold shows an empty watchlist. It requires no desktop
server, network access or credentials.
