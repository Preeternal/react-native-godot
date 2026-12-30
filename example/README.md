# React Native Godot example

This example uses the React Native Community CLI template with React Native
`0.88.0` and React `19.3.0`. It demonstrates two Godot projects, engine lifecycle
controls, and a named subwindow opened through React Navigation native stack.

The main implementation is in [`src/App.tsx`](src/App.tsx). Use Start 1 or
Start 2 to launch a Godot project, and Stop to shut down the engine.
To switch projects, press Stop before the other Start button. Both projects
share one engine instance.
On iOS, `@dr.pogodin/react-native-fs` locates the bundled PCK files. Android
loads the exported resources from `android/app/src/main/assets`.

## Named window input

[Re-export both projects](#export-godot-resources) and rebuild the example
before checking changes to `app_controller.gd`. Each project adds its
[named window](../README.md#named-windows) hidden so the cube keeps receiving
input until the torus has its own surface.

1. Press **Start 1**, drag on the cube, tap **Open Window**, then tap and
   drag on the torus. Tap **Close** and drag on the cube again.
2. Repeat with a quick **Open Window** → **Close** while the view is loading.
   Stop the engine and repeat both cases with **Start 2**.
3. On iOS, trace `InputEventScreenTouch` and `InputEventScreenDrag` in each
   scene's `_input`. Check the scene as well as the event's window ID.
   An embedded child shares its parent's ID. Every drag, release or cancellation
   must follow a press in the same scene for that index. A press still queued
   at detach must leave no trailing events.

### Retrying a stopped surface on iOS

With a Godot 4.8 test build, force a single detach failure for the torus
window. Record its display ID, layer and `onSurfaceReady` count.

1. Confirm the stopped ID rejects input and resizing. Request an
   [update](../README.md#named-windows) without changing the React key.
   The same Godot window should get a new layer and display ID. Drag the
   torus and resize the view. The old ID must still reject events.
2. Request another update at the same size. The layer and ID should stay
   the same, with no extra readiness event.
3. Force another detach failure. Change the React key to remount the view
   and check recovery without an explicit update. Also try stopping the
   engine while the surface is stopped and reopening the window after restart.

## Startup and renderers

The native iOS bridge selects the renderer before creating the instance:
Metal/Mobile on a physical iPhone or iPad, OpenGL ES 3/Compatibility in
Simulator. Android defaults to OpenGL compatibility. **Start 1 Vulkan**
requests Vulkan/Mobile for the first project on compatible SDKs and devices.
This button omits `--verbose` because enabling Vulkan debug names can crash
the Android emulator's Vulkan driver. OpenGL still uses verbose logging.
Stop before changing renderers and check the actual driver in the
`[Main] renderer` log. The example does not force
Metal for every iOS target or retry with another renderer after a failure.
See the library's [renderer choices and device caveats](../README.md#choosing-a-renderer)
for explicit OpenGL, Metal and Vulkan arguments.

Initialization errors show an alert. A native process crash cannot be caught
by this alert. Simulator results do not verify device Metal or predict its
performance; benchmark and check visual differences on a physical device.

## Sky shader restart check

The first project includes [panorama.tscn](project/panorama.tscn), a small
2:1 gradient sky and a mirror sphere with no lamps. Re-export **GodotTest**
from source for the target platform and rebuild the example with that export.
The default entry scene stays on the cube.

For a local test in [App.tsx](src/App.tsx), add a third parameter
`nearest = false` to `initGodot`. Just before its `runOnGodotThread` call,
insert the following block.

```ts
if (name === 'GodotTest') {
    args.push('--scene', 'res://panorama.tscn');
    if (nearest) args.push('--sky-nearest');
}
```

Keep **Start 1** for linear filtering. Add a temporary button that calls
`initGodot('GodotTest', 'opengl3', true)` for nearest filtering. For Android
Vulkan use **Start 1 Vulkan** and `initGodot('GodotTest', 'vulkan', true)`.
Set up both buttons before the run so the process stays alive throughout.

1. Start, wait for the blue sky and orange horizon reflected on the sphere,
   then stop. Repeat three times in the same process with the same filter.
2. Switch to nearest. Tap Stop during startup, then repeat three full cycles.
   Check `[Panorama] filter=` and `[Main] renderer` against the selected options.
3. To verify shader creation, trace `PanoramaSkyMaterial::_update_shader` at
   `shader_create()` and `cleanup_shader()` at `free_rid()` in the engine.
   Expect one creation per start and a cleared slot after each shutdown.
   Restarting the app between cycles would hide a stale static cache.

## Android first frame

The example keeps an opaque gray view over the main window while content
changes. Android submits a frame containing the cover before the example
detaches the old view, switches scenes or destroys the engine. The
example uses `registerFrameCommitCallback` with hardware acceleration
on API 29+. Submission does not establish the exact display time.

1. Press **Start 1**. Alternate **A · Cube** and **B · Torus**. Each press
   replaces the main view and changes the scene in one running instance.
   Repeat B, then switch A → B → A quickly.
2. Press **Attach** to mount a hidden view while the old scene is still
   running. Wait for the attach log, then select A or B. This uses the
   prepared view. No previous shape should appear in it.
3. Pause, select a scene and leave the engine paused. The example reports
   a timeout after five seconds. The cover should remain in place through
   Resume until a new selection succeeds. Also test rotation and backgrounding.
   Press Stop while the torus is visible. The cover should stay up across
   teardown until Start produces the first frame of the new session.
4. Repeat with **Start 1 Vulkan** on a compatible device. Record the SDK,
   driver, GPU and OS for each run. Capture the display externally to check
   the first visible shape and any blank frames.

```sh
adb logcat -v threadtime RTNGodotView:I LibGodot:I LibGodotJNI:I ReactNativeJS:I '*:S'
```

Compare the `[Main] request` and `[Main] cover` IDs with detach, attach/resize,
scene selection, main draw and reveal. Only the latest request may act on a
cover submission or remove the cover on `onSurfaceReady`. Initial startup
and restart use the first automatic event (ID 0) to request a fresh draw.
The cover stays up until that positive ID is ready, since Vulkan can still
be blank on the automatic reveal. Match JS IDs to tokens in the attach
and reveal logs. The elapsed time ends at the JS readiness callback.
Use video for tap-to-visible-frame timing.

## Prerequisites

Use the Node version in the repository's `.nvmrc` and the Yarn version pinned
in `package.json`. Install the React Native Android or iOS toolchain for your
platform. ASDF users can run `asdf install` from the repository root to use
the versions in `.tool-versions`.

Android requires API 29 or newer and an ARM device or ARM emulator. iOS
requires version 15 or newer. Use a Godot editor compatible with the engine
version selected in the library's `package.json`.

## Install dependencies

From the repository root:

```sh
corepack enable
yarn install
```

Installation downloads and checksum-verifies the selected engine archives.
Every repository `yarn install` also restores missing prebuilt directories,
including after a branch switch. Existing copies of the selected version are
reused. No separate engine download command is required for normal setup.

## Export Godot resources

From the `example` directory:

```sh
./export_godot_GodotTest.sh ios
./export_godot_GodotTest2.sh ios
./export_godot_GodotTest.sh android
./export_godot_GodotTest2.sh android
```

Set `GODOT_EDITOR` to the editor executable if it is installed at a custom
location. Export resources with an editor compatible with your runtime.

The scripts look for `/Applications/Godot.app/Contents/MacOS/Godot` by
default. For a different installation, set the executable before exporting:

```sh
export GODOT_EDITOR=/path/to/godot_editor
```

Android exports are unpacked into `android/app/src/main/assets`; iOS exports
are PCK files under `ios`. Re-export after changing a Godot project.

The shared `export_godot.sh` helper accepts these options:

| Option       | Meaning                                     |
| ------------ | ------------------------------------------- |
| `--target`   | Base directory for platform-specific output |
| `--project`  | Godot project directory                     |
| `--name`     | Exported pack or directory name             |
| `--preset`   | Godot export preset                         |
| `--platform` | `ios` or `android`                          |

## Install iOS native dependencies

From the repository root, before the first iOS build and after changing native
dependencies:

```sh
cd example/ios
bundle install
bundle exec pod install
```

## Run

From the repository root:

```sh
yarn example start
```

Keep Metro running. In a separate terminal, from the repository root, run
the command for your platform:

```sh
yarn example ios
# Or:
yarn example android
```

The root aliases `yarn ios` and `yarn android` run the same example commands.
Native changes require rebuilding the app. Press Start 1 or Start 2 after
launching; the example does not start the engine automatically.

Open these projects when using native IDEs:

- Xcode: `example/ios/RTNGodotViewExample.xcworkspace`.
- Android Studio: `example/android`.

If ASDF-managed tools are unavailable in Android Studio, launch it from the
repository root:

```sh
open -a "Android Studio"
```

Stop Metro when finished. For custom engine packages and native debugging,
see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Check TypeScript

From the repository root:

```sh
yarn example typecheck
```

The editor and the example typecheck use the same source export as Metro.
CI also runs `yarn example typecheck --customConditions react-native` after
building the library to check the generated declarations in `lib/`.

The native projects, Metro configuration, codegen integration, and build
commands follow the Community CLI template.
