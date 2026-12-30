"""Exercise Simulator slice selection without Xcode builds or downloaded fixtures."""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import plistlib
import shutil
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "ci/verify-ios-simulator.py"
SPEC = importlib.util.spec_from_file_location("ios_simulator", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class SimulatorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "scripts").mkdir()
        for script in ("prebuilt-config.js", "graphics-profiles.js"):
            shutil.copy(SCRIPT.parents[1] / script, self.root / "scripts")
        self.write_app({})
        entries = []
        self.plists = {}
        for name in ("libgodot", "libgodot-cpp"):
            entries.append(dict(name=name, destination_base_dir="ios/libs",
                                version="fixture", filename=name + ".xcframework.zip",
                                with_recording=dict(version="recording")))
            framework = self.root / "ios/libs" / name / "fixture" / (name + ".xcframework")
            binary = framework / "ios-arm64-simulator" / (name + ".framework") / name
            binary.parent.mkdir(parents=True)
            binary.write_bytes(b"inert binary fixture")
            self.plists[name] = framework / "Info.plist"
            self.write_slice(name)
        (self.root / "package.json").write_text(json.dumps(dict(name="library", prebuiltFiles=entries)))
        self.host = self.root / "ios/GodotModule.mm"
        shutil.copy(SCRIPT.parents[2] / "ios/GodotModule.mm", self.host)
        self.exports = "_libgodot_create_godot_instance\n_libgodot_destroy_godot_instance"
        self.write_version(7, 2)

    def write_app(self, config, name="example"):
        app = self.root / name
        app.mkdir(exist_ok=True)
        (app / "package.json").write_text(json.dumps(dict(name=name, reactNativeGodot=config)))
        return app

    def write_version(self, minor, patch_version, variant="fixture"):
        version = (self.root / "ios/libs/libgodot-cpp" / variant / "libgodot-cpp.xcframework"
                   / "ios-arm64-simulator/Headers/godot_cpp/core/version.hpp")
        version.parent.mkdir(parents=True, exist_ok=True)
        version.write_text(f"#define GODOT_VERSION_MAJOR 4\n#define GODOT_VERSION_MINOR {minor}\n"
                           f"#define GODOT_VERSION_PATCH {patch_version}\n")

    def write_slice(self, name, platform="ios", variant="simulator", architectures=None):
        entry = dict(LibraryIdentifier="ios-arm64-simulator",
                     LibraryPath=name + ".framework", HeadersPath="Headers", SupportedPlatform=platform,
                     SupportedPlatformVariant=variant,
                     SupportedArchitectures=architectures or ["arm64"])
        self.plists[name].write_bytes(plistlib.dumps(dict(AvailableLibraries=[entry])))

    def verify(self, architectures, binary_architectures="arm64", app_root=None):
        def output(command, text):
            return self.exports if command[1] == "nm" else binary_architectures

        with patch.object(MODULE.subprocess, "check_output", side_effect=output), \
                contextlib.redirect_stdout(io.StringIO()):
            MODULE.verify(self.root, architectures, app_root)

    def test_create_abi_must_match_bindings(self):
        self.write_version(8, 0)
        with self.assertRaisesRegex(ValueError, "create/destroy ABI"):
            self.verify(["arm64"])
        self.exports += "\n_libgodot_create_godot_instance_with_logger"
        self.verify(["arm64"])
        self.write_version(7, 2)
        with self.assertRaisesRegex(ValueError, "create/destroy ABI"):
            self.verify(["arm64"])

    def test_arm64_packages(self):
        self.write_slice("libgodot-cpp", architectures=["arm64", "x86_64"])
        self.verify(["arm64"], "arm64 x86_64")

    def test_ios_override_checks_recording_bindings_even_when_default_pair_is_valid(self):
        for plist in self.plists.values():
            shutil.copytree(plist.parents[1], plist.parents[2] / "recording")
        self.write_version(8, 0, "recording")
        self.write_app(dict(microphone=True, platforms=dict(ios=dict(microphone=False))))
        self.verify(["arm64"])
        self.write_app(dict(microphone=False, platforms=dict(ios=dict(microphone=True))))
        with self.assertRaisesRegex(ValueError, "incompatible LibGodot"):
            self.verify(["arm64"])

    def test_recording_engine_cannot_fall_back_to_installed_default(self):
        consumer = self.write_app(dict(microphone=True), "consumer")
        with self.assertRaisesRegex(FileNotFoundError, "recording"):
            self.verify(["arm64"], app_root=consumer)

    def test_legacy_host_rejected_even_if_engine_and_bindings_both_use_48(self):
        self.host.write_text('auto create = dlsym(handle, "libgodot_create_godot_instance");')
        self.verify(["arm64"])
        self.write_version(8, 0)
        self.exports += "\n_libgodot_create_godot_instance_with_logger"
        with self.assertRaisesRegex(ValueError, "GodotModule.mm"):
            self.verify(["arm64"])

    def test_universal_request_rejected_for_arm64_engine(self):
        with self.assertRaisesRegex(ValueError, "need Simulator"):
            self.verify(["arm64", "x86_64"])

    def test_device_slice_does_not_substitute_for_simulator(self):
        self.write_slice("libgodot", variant="")
        with self.assertRaisesRegex(ValueError, "available \\[\\]"):
            self.verify(["arm64"])

    def test_cpp_slice_must_also_support_architecture(self):
        self.write_slice("libgodot-cpp", architectures=["x86_64"])
        with self.assertRaisesRegex(ValueError, "libgodot-cpp: need Simulator"):
            self.verify(["arm64"])

    def test_metadata_cannot_substitute_for_binary_architecture(self):
        with self.assertRaisesRegex(ValueError, "differ from binary"):
            self.verify(["arm64"], "x86_64")

    def test_missing_binary(self):
        binary = self.plists["libgodot"].parent / "ios-arm64-simulator/libgodot.framework/libgodot"
        binary.unlink()
        with self.assertRaisesRegex(ValueError, "missing Simulator binary"):
            self.verify(["arm64"])


if __name__ == "__main__":
    unittest.main()
