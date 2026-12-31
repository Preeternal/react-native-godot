# @preeternal/react-native-godot

[![npm version](https://img.shields.io/npm/v/@preeternal/react-native-godot.svg)](https://www.npmjs.com/package/@preeternal/react-native-godot)
[![npm downloads](https://img.shields.io/npm/dm/@preeternal/react-native-godot.svg)](https://www.npmjs.com/package/@preeternal/react-native-godot)
[![Patreon](https://img.shields.io/endpoint?url=https%3A%2F%2Fshieldsio-patreon.vercel.app%2Fapi%2F%3Fusername%3Dpreeternal%26type%3Dpatrons)](https://www.patreon.com/preeternal)

Bring interactive Godot scenes into your React Native app on Android and iOS.
Build animated 3D previews, product viewers, interactive diagrams or small games
alongside your existing screens and navigation.

Author scenes and animations in Godot, then control them from TypeScript or
JavaScript. React Native handles the app UI; Godot renders inside a native view.

## Features

- Embed the main Godot window and named subwindows in React Native screens.
- Start, stop and restart the engine with different Godot projects.
- Pause and resume a running instance.
- Access Godot objects, methods, properties, signals and Callables from JavaScript.
- Run Godot and its JavaScript worklets on a dedicated thread.
- Choose OpenGL Compatibility, Metal on iOS devices, or Vulkan on Android.
- Use audio playback by default and opt into microphone capture when needed.

## Versions

| Library release                | Godot version | Source branch                                                                  |
| ------------------------------ | ------------- | ------------------------------------------------------------------------------ |
| `0.1.0` — previous release     | 4.5.1         | [`godot-4.5`](https://github.com/Preeternal/react-native-godot/tree/godot-4.5) |
| `0.2.x` — this README          | 4.7.2         | [`godot-4.7`](https://github.com/Preeternal/react-native-godot/tree/godot-4.7) |

The 0.2.x release line uses Godot 4.7.2. See the [4.8 preview measurements](#godot-48-preview-builds)
for experimental builds. The `godot-4.5` branch remains available for backports.

## Compatibility

| Requirement  | Supported configuration                                             |
| ------------ | ------------------------------------------------------------------- |
| React Native | New Architecture                                                    |
| Worklets     | Version satisfying this package's [peer dependencies](package.json) |
| iOS          | 15.0 or newer                                                       |
| Android      | Android 10 / API 29 or newer; `arm64-v8a` and `armeabi-v7a`         |
| Expo         | Development Builds; Expo Go cannot load this native module          |

The library includes a pinned engine; you do not need to build Godot yourself.
This branch uses
[LibGodot `4.7.2.preeternal.2`](https://github.com/Preeternal/libgodot/releases/tag/4.7.2.preeternal.2),
based on Godot 4.7.2. Export your Godot content with a compatible editor.

## Installation

Install the library and its Worklets dependency:

```sh
yarn add @preeternal/react-native-godot react-native-worklets
```

Or with npm:

```sh
npm install @preeternal/react-native-godot react-native-worklets
```

React Native autolinks the native module. Installation downloads the pinned
LibGodot binaries from GitHub and verifies archive checksums. Allow the package's
install script if your package manager requires script approval.

If the automatic download did not run or failed, retry it from your app directory:

```sh
node node_modules/@preeternal/react-native-godot/scripts/download-prebuilt.js
```

This downloads missing engine packages and verifies their checksums. Then retry
your native dependency installation or build.

Add the Worklets plugin last in your application's Babel plugins:

```js
module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: ['react-native-worklets/plugin'],
};
```

In an Expo app, keep the `babel-preset-expo` preset.

### iOS: CocoaPods (default)

From your app directory:

```sh
cd ios
bundle exec pod install
cd ..
```

Rebuild the native app after installation.

### iOS: Swift Package Manager (React Native 0.87+)

SwiftPM is an experimental, opt-in alternative to CocoaPods. Every native
dependency, including Worklets, must provide a compatible SwiftPM manifest.

To migrate your app once:

```sh
cd ios
npx react-native spm --deintegrate
```

After a fresh clone or a dependency change, generate the SwiftPM workspace
from your app's `ios` directory:

```sh
npx react-native spm
```

Use React Native's generated workspace; this library's manifest depends on
React Native's generated headers and codegen products.

### Android

In a Community CLI app, set `minSdkVersion` to at least `29` in
`android/build.gradle`:

```groovy
buildscript {
    ext {
        minSdkVersion = 29
    }
}
```

Keep your other existing build settings. Set the supported architectures in
`android/gradle.properties`:

```properties
reactNativeArchitectures=armeabi-v7a,arm64-v8a
```

Use an ARM device or ARM emulator. The bundled engine does not contain x86 or
x86_64 binaries. The library registers its bundled Maven repository automatically.

### Expo Development Builds

Register the config plugin in `app.json` or `app.config.js`:

```json
{
  "expo": {
    "plugins": [
      [
        "@preeternal/react-native-godot",
        {
          "iosPacks": ["./assets/main.pck"]
        }
      ]
    ]
  }
}
```

`iosPacks` is optional. It lists PCK files to add to the iOS app bundle.
The plugin configures Android's minimum SDK, ARM architectures, Maven repository
and Godot asset retention. Run `npx expo prebuild` after changing this
configuration, then rebuild your Development Build.

## Add your Godot project

Before exporting, check that your SDK supports the project's renderer.
The standard SDK includes both device drivers. If you only need GLES, see
[graphics profiles and app size](#choosing-a-graphics-profile).

Export your Godot project as a content pack (PCK or ZIP).

- **Android:** extract the exported ZIP into
  `android/app/src/main/assets/main/`, including its hidden `.godot` directory.
  Start the engine with `--path /main`.
- **iOS:** add `main.pck` to your Xcode app target's Copy Bundle Resources,
  or list it in the Expo plugin's `iosPacks`. Start the engine with
  `--main-pack` and its absolute path in the app bundle.

For unpacked Android exports, preserve hidden Godot resources in your app's
`android/app/build.gradle`:

```groovy
android {
    androidResources {
        ignoreAssetsPattern = "!.svn:!.git:!.ds_store:!*.scc:<dir>_*:!CVS:!thumbs.db:!picasa.ini:!*~"
    }
}
```

Expo apps receive this setting from the config plugin. Without it, exported
scenes and imported resources under `.godot` may be missing from the APK.

You can also load content from an accessible directory or pack downloaded to
the app's private storage. Pass its path to `createInstance`.

## Usage

The following example uses `MainBundlePath` to locate the iOS pack. Install
this helper if your app does not already have another way to find the bundle:

```sh
yarn add @dr.pogodin/react-native-fs
```

Install its native dependencies before rebuilding on iOS.

```tsx
import { Button, Platform, View } from 'react-native';
import { MainBundlePath } from '@dr.pogodin/react-native-fs';
import {
  RTNGodot,
  RTNGodotView,
  runOnGodotThread,
} from '@preeternal/react-native-godot';

function startGodot() {
  const args =
    Platform.OS === 'android'
      ? [
          '--path',
          '/main',
          '--rendering-driver',
          'opengl3',
          '--rendering-method',
          'gl_compatibility',
        ]
      : ['--main-pack', `${MainBundlePath}/main.pck`];
  args.push('--display-driver', 'embedded');

  return runOnGodotThread(() => {
    'worklet';
    if (RTNGodot.getInstance() == null) {
      if (RTNGodot.createInstance(args) == null) {
        throw new Error('Godot failed to start. Check the native logs.');
      }
    }
  });
}

function stopGodot() {
  return runOnGodotThread(() => {
    'worklet';
    RTNGodot.destroyInstance();
  });
}

export default function App() {
  return (
    <View style={{ flex: 1 }}>
      <Button
        title="Start"
        onPress={() => {
          startGodot().catch(console.error);
        }}
      />
      <Button
        title="Stop"
        onPress={() => {
          stopGodot().catch(console.error);
        }}
      />
      <RTNGodotView style={{ flex: 1 }} />
    </View>
  );
}
```

Start is explicit. `RTNGodotView` displays the engine's main window when
`windowName` is omitted. Give the view a nonzero size. The `embedded` display
driver is required.

On Android, you can start the engine before mounting `RTNGodotView` once
React Native has resumed the host Activity. The JavaScript bundle can load
earlier. If `createInstance` runs before the Android host is initialized,
the call fails and you can retry after resume. The bridge does not queue
the request.

Only one engine instance runs at a time. After stopping it, start a new instance
with the same arguments or a different project. Stop the engine when your app
no longer needs it; removing a view is not a request to destroy the engine.

### Pause and resume

Call these on the main JavaScript thread:

```typescript
RTNGodot.pause();
RTNGodot.resume();
const paused = RTNGodot.is_paused();
```

Pausing keeps the instance alive.
For previews shown across several screens, reuse the instance and pause it
when it is idle instead of loading the project on every navigation. Release
scene references and signal handlers when their consumer goes away.

### Surface readiness and the first frame

On iOS and Android, the bridge sends `onSurfaceReady` after it asks the
platform to reveal the rendering layer. A resize can trigger another event.
Track scene readiness separately. The event alone cannot identify the
visible scene or tell you when a frame reached the display.

#### iOS

When a view acquires the rendering layer or its pixel size changes, the
bridge hides the layer, resizes the Godot window and runs one iteration.
Before revealing the layer it checks that the view still owns it and the
resize is current. On iOS, `nativeEvent.requestId` is always `0`.

Changing scenes in the same view at the same size does not trigger a new
event. Keep the existing surface readiness and track the new scene's load
state separately. iOS ignores `androidFrameRequest`.

#### Android main window

The main window retains its buffer across views. The bridge hides the
layer when attaching it to a new view. It checks the drawable size before
an iteration, waits for Godot's draw count to advance and synchronizes the
rendering thread. The UI thread then submits the visibility transaction
for the current attachment and request. The engine must be running and
drawing.

Omitting `androidFrameRequest` or passing zero selects automatic mode.
The layer appears even without a handler. In this mode, `nativeEvent.requestId`
is `0`. Android named windows ignore this prop and do not emit this event.

For a scene change, set `androidFrameRequest={-1}` while preparing content.
After the target scene is active on the Godot thread, pass a fresh positive
32-bit integer. Keep that value until the next content change. The same
protocol works when reusing a mounted view.

```tsx
<RTNGodotView
  style={styles.preview}
  androidFrameRequest={sceneReady ? requestId : -1}
  onSurfaceReady={({ nativeEvent }) => {
    if (nativeEvent.requestId === requestId) showControls();
  }}
/>
```

A resize invalidates pending draws and can produce another event with the
same ID. Already visible content stays visible during a resize alone.
Check the latest request ID when handling queued events. Keep a placeholder
and offer a retry if loading fails or no event arrives.
See the [scene switch example](example/README.md#android-first-frame).

### Named windows

Create a Godot `Window` with the matching name. Set `window.visible = false`
before adding it to the scene tree. Otherwise the embedded window can take
input from the main scene while the native view is mounting. The bridge
shows the window when attaching its surface.

```tsx
<RTNGodotView style={{ flex: 1 }} windowName="subwindow" />
```

The [example app](example/README.md) demonstrates this with React Navigation.

On Android, the first size update from a new surface takes ownership of
its window name. If two views overlap during navigation, touches, size
changes and removal of the previous view no longer affect the replacement.
Removing the new view does not reactivate the previous one.

With Godot 4.8 on Android and iOS, a failed detach can leave a named window
holding a stopped surface. Once the cause of the failure has cleared, request
an update on the Godot thread to retry with the new view still mounted.

```ts
await runOnGodotThread(() => {
    'worklet';
    RTNGodot.updateWindow('subwindow', true);
});
```

The worklet can finish before the replacement is ready. If detach fails
again, the old surface stays blocked.

- Android keeps the latest surface request and blocks input until Godot
  accepts it. `onSurfaceReady` applies only to the [main window](#android-main-window).
- On iOS, updating or remounting the view replaces a stopped surface.
  Updating a working surface leaves it alone. Wait for `onSurfaceReady`
  before resuming interaction.

## Platform notes

### Choosing a renderer

OpenGL Compatibility is a useful starting point for embedded previews and broad
device coverage. Metal and Vulkan make Godot's Mobile renderer available for
scenes that need its rendering features. Choose for your scene and target
hardware: a newer graphics API does not automatically make a simple preview
faster. See Godot's [renderer comparison](https://docs.godotengine.org/en/stable/tutorials/rendering/renderers.html).

| Target        | Driver / rendering method      | When to use it                                            |
| ------------- | ------------------------------ | --------------------------------------------------------- |
| Android       | `opengl3` / `gl_compatibility` | Starting point; used by the example                       |
| Android       | `vulkan` / `mobile`            | Optional; validate on your target GPUs                    |
| iPhone/iPad   | `metal` / `mobile`             | Native bridge default when renderer arguments are omitted |
| iPhone/iPad   | `opengl3` / `gl_compatibility` | Explicit Compatibility option                             |
| iOS Simulator | `opengl3` / `gl_compatibility` | Default for the pinned 4.7.2 SDK and Release builds      |

On an ARM64 iOS Simulator, omit both renderer arguments for automatic
selection. With a 4.8 dual-driver SDK (the `-sim-angle-` archive), the native
Debug build selects `opengl3_angle` with `gl_compatibility`. ANGLE runs OpenGL ES
over Metal. Release keeps system OpenGL ES (EAGL). To use EAGL in Debug,
pass `opengl3` as shown below. Both drivers use the same archive. Requesting
ANGLE on a device or with an EAGL-only SDK fails before engine creation.

Pass the driver and method together in the arguments to `createInstance`,
alongside your content path and `--display-driver embedded`:

```typescript
// OpenGL Compatibility on Android or iOS, including Simulator:
const rendererArgs = [
  '--rendering-driver',
  'opengl3',
  '--rendering-method',
  'gl_compatibility',
];

// Metal / Mobile on a physical iPhone or iPad:
const metalArgs = [
  '--rendering-driver',
  'metal',
  '--rendering-method',
  'mobile',
];

// Vulkan / Mobile on a compatible Android device:
const vulkanArgs = [
  '--rendering-driver',
  'vulkan',
  '--rendering-method',
  'mobile',
];
```

**Omit `--verbose` by default when using Vulkan on Android.** This flag
can enable Vulkan debug object names. Setting these names caused a driver
crash at startup on the Android.

Select the renderer before starting the engine. The bridge does not implement
an automatic retry with a different renderer after startup failure. A
JavaScript error handler чыcannot recover from a native crash. If you expose a
renderer preference, keep a way to reset it before the next engine startup.

Practical things to check before shipping:

- **Lighting and materials:** Compatibility and Mobile can produce different
  lighting, shadows and shader results. Tune the scene for each renderer you
  offer, especially when matching a 3D background to the surrounding app UI.
- **Android Vulkan:** black background regions, composition artifacts and slow
  first display have been observed on some devices with embedded content.
  Treat Vulkan as an opt-in path and test both inline and fullscreen views;
  the Android version alone does not establish GPU/driver compatibility.
- **First display:** loading a scene and preparing shaders can cost more than
  showing it again. Compare Release builds on real devices, measuring both
  first use and reuse. Creating an instance offscreen does not guarantee that
  every shader has been prepared. See Godot's [shader compilation guidance](https://docs.godotengine.org/en/stable/tutorials/performance/pipeline_compilations.html).
- **Simulator:** the native Godot `metal` driver is unavailable. Explicit
  requests for it are rejected before engine creation. Check frame rates and
  visuals on your target devices separately.

### Godot 4.8 preview builds

These measurements cover experimental LibGodot 4.8 builds without microphone
capture. Version 0.2.3 ships with the 4.7.2 SDK built with `speed_trace`.
The profiles below are build settings for LibGodot 4.8.

#### Choosing a graphics profile

Set `reactNativeGodot.platforms.android.graphics` and
`reactNativeGodot.platforms.ios.graphics` in the app's `package.json`
before installing the native SDK. Omit either key to use `standard` on that
platform. It includes **one engine** with GLES + Vulkan on Android or
GLES + Metal on iPhone and iPad.

| Step | Where | Effect |
| --- | --- | --- |
| 1. Select the binary | App `package.json` | On Android, `gles` and `gles-size` omit Vulkan and Godot's RenderingDevice. See [release sizes](#release-sizes-in-the-example-app). |
| 2. Choose the project renderer | Godot Project Settings → Rendering → Renderer | Choose Compatibility for GLES or Mobile for Vulkan/Metal. Check `rendering_method.mobile`. This leaves the binary size unchanged. |
| 3. Start Godot | [Arguments to `createInstance`](#choosing-a-renderer) | Explicit arguments override project defaults. The 4.8 bridge checks the requested driver and method before engine creation. |

**Availability depends on the installed release.** Version 0.2.3 ignores
`graphics`. This branch validates it before downloading. The current 4.7.2
pin offers only `standard`. A 4.8 release must list the profile for that
platform and [microphone setting](#select-microphone-capture-per-platform).
An unsupported value fails with the available choices.

**Planned 4.8 release candidate.** Each row is planned with and without
microphone capture. Choose one value per platform. The profile includes
the compiler setting, so there is no separate `optimization` field.

| Platform | `graphics` | Device drivers | Optimization |
| --- | --- | --- | --- |
| Android | `standard` (default) | GLES + Vulkan | `speed_trace` (`-O2`) |
| Android | `gles` | GLES | `speed_trace` (`-O2`) |
| Android | `gles-size` | GLES | `size` (`-Os`) |
| iOS | `standard` (default) | GLES + Metal | `speed_trace` (`-O2`) |
| iOS | `standard-size` | GLES + Metal | `size` (`-Os`) |

With that release, this example optimizes both binaries for size and
removes Vulkan on Android. To keep GLES only on Android with `-O2`,
change `gles-size` to `gles`.

```json
{
  "reactNativeGodot": {
    "microphone": false,
    "platforms": {
      "android": { "graphics": "gles-size" },
      "ios": { "graphics": "standard-size" }
    }
  }
}
```

**VS Code completion.** Add the following association to the app's
`.vscode/settings.json` (append to any existing `json.schemas` array).
It extends the npm package schema. Press Ctrl+Space in a `graphics` value
to see the profiles for the effective microphone setting.

```json
{
  "json.schemas": [
    {
      "fileMatch": ["/package.json"],
      "url": "./node_modules/@preeternal/react-native-godot/scripts/package.schema.json"
    }
  ]
}
```

**Changing or restoring a profile.** Edit the field or remove it to restore
`standard`. From the app directory, run the downloader again.

```sh
node node_modules/@preeternal/react-native-godot/scripts/download-prebuilt.js
```

Refresh iOS dependencies with `bundle exec pod install` or regenerate SwiftPM
autolinking with `npx react-native spm` in `ios`. For Expo, rerun
`npx expo prebuild`. Rebuild the affected native apps. A Metro reload cannot
replace a linked engine.

**What happens with an incompatible renderer?** Godot can export a project
even when its preferred renderer is missing from the app. The 4.8 bridge
defaults a GLES-only device build to `opengl3` / `gl_compatibility`.
Explicitly requesting Vulkan, Metal or an incompatible method in that build
stops startup with a native log message. There is no automatic retry.
Check your shaders and scenes with Compatibility before switching.
The [LibGodot build profiles](https://github.com/Preeternal/libgodot/blob/libgodot_48/doc/CI.md#mobile-release-profiles)
determine which drivers and compiler optimizations each binary contains.

`ios.graphics` selects the **device** binary. On a dual-driver Simulator
slice, Debug defaults to ANGLE and Release to system GLES. Pass
`opengl3` explicitly to use system GLES in Debug. `angle` is never a
device profile.

#### Release sizes in the example app

Android with both drivers at `-Os` and GLES-only iOS were measured for
comparison and are outside the [planned profiles](#choosing-a-graphics-profile).

All sizes are in MiB. "Both" includes GLES + Vulkan on Android and
GLES + Metal on iPhone. `speed_trace` uses `-O2` and `size` uses `-Os`
with the Clang toolchains tested here. The separate Godot `speed` setting
(`-O3`) was outside this comparison.

| Device drivers | Optimization  | Android ARM64 engine | Android AAB | Android ARM64 download | iPhone engine | Local IPA |
| -------------- | ------------- | -------------------: | ----------: | ---------------------: | ------------: | --------: |
| Both           | `speed_trace` |                57.67 |       71.90 |                  33.56 |         57.18 |     27.22 |
| Both           | `size`        |                53.01 |       66.91 |                  31.44 |         40.55 |     22.37 |
| GLES only      | `speed_trace` |                51.53 |       66.36 |                  30.98 |         49.28 |     24.05 |
| GLES only      | `size`        |                47.51 |       61.95 |                  29.08 |         34.44 |     19.78 |

At `speed_trace`, switching to GLES only reduced the estimated Android ARM64
download from 33.56 to 30.98 MiB (**2.58 MiB** saved) and the local iPhone
IPA from 27.22 to 24.05 MiB (**3.17 MiB** saved).

Engine columns show the uncompressed native binary. Package columns include
React Native 0.88.0, Hermes and both example scenes. The AAB contains ARM64
and ARM32. Android download is a bundletool 1.18.3 estimate for one ARM64
device (API 35, 420 dpi, ru-RU). The IPA is a locally compressed unsigned
arm64 app. App Store download sizes require a distribution build. Simulator
ANGLE is excluded from the iPhone binary.

The two archives a developer downloads per platform (engine and C++ bindings)
total 73.82 MiB on Android and 75.82 MiB on iOS for the full `speed_trace`
profile, or 68.83 and 66.79 MiB for the full `size` profile. These totals
include development files. Only the relevant native code ships in the app.

#### Runtime in the example app

Each cell shows `speed_trace` → `size`. The Android builds used the same
GLES renderer with or without Vulkan compiled in. Both Simulator builds
used ANGLE on Metal. The iPhone driver selection only affects the device slice.

| ARM64 environment         | First frame (ms) |           FPS | Frame p95 (ms) | Process CPU (%) |     RSS (MiB) | 2,000 animation steps (ms) |
| ------------------------- | ---------------: | ------------: | -------------: | --------------: | ------------: | -------------------------: |
| Android AVD, both drivers |    661.5 → 683.0 | 44.20 → 43.64 |  30.52 → 30.70 |     53.0 → 51.9 | 283.2 → 279.3 |     15.63 → 17.60 (+12.6%) |
| Android AVD, GLES only    |    649.0 → 668.0 | 43.13 → 44.10 |  30.62 → 30.45 |     53.1 → 54.0 | 280.1 → 276.6 |     15.61 → 17.84 (+14.3%) |
| iOS Simulator, ANGLE      |    321.0 → 345.5 | 59.98 → 59.99 |  17.33 → 17.22 |       6.7 → 7.1 | 291.5 → 282.9 |      16.03 → 17.24 (+7.6%) |

These are medians of four runs per Android build and six per Simulator
build on an M4 Max. Each run started a fresh Release process after a warm-up.
The Android 16 emulator used software rendering (SwiftShader) and
recompiled a cached shader at startup. The iOS 27.2 Simulator used the host
GPU and reported two different initial window sizes across launches.
Compare builds within each row. Treat startup differences as inconclusive.

First frame runs from the JS request to start Godot until its first
`frame_post_draw`.
FPS and p95 cover 240 draw intervals after 60 warm-up frames. CPU covers the
whole app process (100% = one core). The cube scene also advances a synthetic
64-bone animation. The last column gives the median of five batches of
2,000 pose updates per run without waiting for the display. The percentages
show the change in batch time, calculated before rounding. They do not
predict FPS loss on a phone. Test your own scenes on physical devices before
choosing a profile.

### Android input

The embedded Android view currently forwards touch input. Godot's virtual
keyboard, hardware keyboard, mouse, gamepad and sensor input, and standalone
Godot Android plugins are not connected to this embedded path. Use React Native
controls for interactions requiring those features.

## Audio and microphone

**Audio playback is enabled. Microphone capture is excluded from the default
build.** No configuration is needed for projects that only play sound.

Apple can require `NSMicrophoneUsageDescription` when a bundled SDK references
protected microphone APIs, even if your app never records audio. The default
LibGodot build removes capture code and its iOS microphone permission API
references at compile time. Muting audio or disabling input at runtime cannot
remove those references. See Apple's [protected resource requirements](https://developer.apple.com/documentation/uikit/requesting-access-to-protected-resources).
Other SDKs in your app may still require their own purpose strings.

### Select microphone capture per platform

To enable capture on both platforms, set `reactNativeGodot.microphone` to
`true` in your app's `package.json`. To enable it on Android only, use this
configuration (swap `android` for `ios` for iOS only).

```json
{
  "reactNativeGodot": {
    "platforms": {
      "android": { "microphone": true }
    }
  }
}
```

Each platform uses its own boolean first, then the global value, then `false`.
An explicit `false` overrides a global `true`. Remove the platform's
`microphone` field to inherit again.

The downloader, Gradle, Expo, CocoaPods and React Native SwiftPM autolinking
use the same selection. Each platform gets LibGodot and matching bindings
for Godot 4.7.2, either `4.7.2.preeternal.1` with capture or
`4.7.2.preeternal.2` without it.

After editing `package.json`, run this from the app directory.

```sh
node node_modules/@preeternal/react-native-godot/scripts/download-prebuilt.js
```

Alternatively, append `--with-recording` or `--without-recording` to save
the global value without clearing overrides. Add `--platform android` or
`--platform ios` to change only that override. The downloader always
processes both platforms.

Refresh affected native projects and rebuild. For iOS, run
`bundle exec pod install` or `npx react-native spm` in `ios`. For Expo,
rerun `npx expo prebuild` before rebuilding your Development Build.

Your app handles microphone permissions on platforms that record audio.
Set `NSMicrophoneUsageDescription` on iOS or declare and request
`RECORD_AUDIO` on Android. Enable `audio/driver/enable_input=true` in
your Godot project and re-export it.

### Silent previews and background music

For visual-only content, select the `Dummy` audio driver in `project.godot`,
then re-export and rebuild your app:

```ini
[audio]

driver/driver="Dummy"
driver/enable_input=false
```

This disables Godot audio output and input, avoiding its use of the platform
audio driver when the preview needs no sound. Setting the master volume to
zero still leaves that driver active. Check music from another app alongside
your app's own audio session settings. See [Godot's audio driver setting](https://docs.godotengine.org/en/stable/classes/class_projectsettings.html#class-projectsettings-property-audio-driver-driver).

## Godot API

Use `runOnGodotThread` for engine calls and scene-tree access. It returns a
Promise, so handle errors in your calling code. Obtain the API inside the
worklet after starting the engine:

```typescript
await runOnGodotThread(() => {
  'worklet';
  if (RTNGodot.getInstance() == null) return;

  const Godot = RTNGodot.API();
  const vector = Godot.Vector2();
  vector.x = 1;
  vector.y = 2;

  const sceneTree = Godot.Engine.get_main_loop();
  if (!sceneTree) return;

  const root = sceneTree.get_root();
  const player = root.find_child('Player', true, false);
  if (player) {
    player.set_position(vector);
  }
});
```

Singletons are properties such as `Godot.Engine`. Constructors, properties
and methods follow the Godot API exposed by the bundled engine.

### Signals

Connect JavaScript functions to Godot signals from a worklet:

```typescript
await runOnGodotThread(() => {
  'worklet';
  if (RTNGodot.getInstance() == null) return;

  const Godot = RTNGodot.API();
  const sceneTree = Godot.Engine.get_main_loop();
  if (!sceneTree) return;

  const button = sceneTree.get_root().find_child('Button', true, false);
  if (button) {
    button.pressed.connect(function () {
      console.log('Button pressed');
    });
  }
});
```

Callbacks execute in the Godot runtime. Disconnect signal handlers when your
application no longer needs them.

### Callables

Godot methods accepting a `Callable` can receive JavaScript functions.
For example, attach this GDScript to a node named `RNInterface`:

```gdscript
extends Node

func test_callable(callback: Callable) -> void:
    callback.call("Hello from Godot")
```

Call it from the Godot thread:

```typescript
await runOnGodotThread(() => {
  'worklet';
  if (RTNGodot.getInstance() == null) return;

  const sceneTree = RTNGodot.API().Engine.get_main_loop();
  if (!sceneTree) return;

  const node = sceneTree.get_root().find_child('RNInterface', true, false);
  if (node) {
    node.test_callable(function (message: string) {
      console.log(message);
    });
  }
});
```

### Threading and object lifetime

Godot runs on a thread separate from the native UI and React Native JavaScript
threads. `runOnGodotThread` schedules a Worklets function on that thread.

Godot object references belong to the JavaScript runtime where they were
obtained. Keep API access and object manipulation inside Godot worklets; do not
pass Godot objects between the main JavaScript runtime and the Godot runtime.
Pause and resume keep these references valid. After `destroyInstance`, obtain
a fresh API and new objects, constructors and methods inside the next instance's
worklet. Access through a stale reference throws `Godot instance is no longer
active`. The bridge releases native values on the Godot thread before shutdown,
even if JavaScript still holds their wrappers.

## Upgrading from 4.5

The 4.7 line keeps the `RTNGodot`, `RTNGodotView` and `runOnGodotThread` entry
points. Upgrade the library, its native engine packages and your exported Godot
content together:

1. Re-export PCK/ZIP content with Godot 4.7.2. Include the re-exported `.godot`
   resources on Android; replace bundled packs and version any downloaded
   content caches so an old export is not reused accidentally.
2. Refresh native dependencies and rebuild the app. The library installs its
   matching engine and bindings automatically; keep custom 4.5 binaries out
   of a 4.7 installation. A JavaScript reload is insufficient.
3. Review renderer arguments. An iOS device now defaults to Metal/Mobile;
   choose `opengl3` / `gl_compatibility` explicitly to retain Compatibility.
   Check lighting, shaders and the first visible frame on real devices.
4. If your app records audio, [select microphone capture per platform](#select-microphone-capture-per-platform)
   and configure permissions. Playback-only apps can use the default build.
5. Check Start → Stop → Start, pause/resume, navigation, resize and any named
   windows used by your app. Drop old Godot object references after Stop.

For an app staying on 4.5, keep its library release and exported content
together. The `godot-4.5` branch remains separate from the 4.7 line.
See the [release notes](CHANGELOG.md) for the changes in this migration.

## Examples

See the [example app and its setup instructions](example/README.md) for two
Godot projects, lifecycle controls and a named subwindow.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, checks,
custom engine builds, debugging and release tooling.

Issues and pull requests are welcome in the
[GitHub repository](https://github.com/Preeternal/react-native-godot).
See the [code of conduct](CODE_OF_CONDUCT.md).

## Upstream / credits

This maintained fork builds on the native bridge, platform integration and
LibGodot integration developed by [Migeran](https://migeran.com).
[Born](https://born.com) deserves credit for the original
[React Native adaptation](https://github.com/borndotcom/react-native-godot)
and early product integration.

The fork adds the Godot 4.7 integration, renderer selection, native lifecycle
and surface handling fixes, and installation tooling described in the
[release notes](CHANGELOG.md). It is used in an actively developed app;
maintenance follows practical integration needs and available time.

## License

MIT. See [LICENSE](LICENSE) for details.

Made with [create-react-native-library](https://github.com/callstack/react-native-builder-bob).
