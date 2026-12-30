#!/usr/bin/env python3
"""Check the installed Simulator slices and the LibGodot create ABI."""

import argparse
import json
from pathlib import Path
import plistlib
import re
import subprocess


def verify_create_abi(engine, headers, architectures, host):
    version = (headers / "godot_cpp/core/version.hpp").read_text()
    parts = dict(re.findall(r"^#define GODOT_VERSION_(MAJOR|MINOR|PATCH) (\d+)$",
                            version, re.MULTILINE))
    bindings = ".".join(parts[key] for key in ("MAJOR", "MINOR", "PATCH"))
    legacy = bindings == "4.7.2"
    # A local override can replace both XCFrameworks while leaving the old RN host in place.
    create = "libgodot_create_godot_instance"
    logger = create + "_with_logger"
    if not legacy and not re.search(rf'\bdlsym\s*\(\s*\w+\s*,\s*"{logger}"\s*\)', host.read_text()):
        raise ValueError(f"{host} must look up {logger} for {bindings}")
    required = {"_" + (create if legacy else logger), "_libgodot_destroy_godot_instance"}
    for arch in architectures:
        exports = subprocess.check_output(
            ["xcrun", "nm", "-arch", arch, "-gUj", str(engine)], text=True).split()
        # In 4.8 the original name still exists, but takes only three arguments.
        if not required.issubset(exports) or (legacy and "_" + logger in exports):
            raise ValueError(f"{arch}: incompatible LibGodot create/destroy ABI for {headers}")
    return bindings


def verify(root, architectures, app_root=None):
    app_root = app_root or root / "example"
    if not (app_root / "package.json").is_file():
        raise ValueError(f"Missing app package.json in {app_root}")
    # Both variants may be installed. Follow the same iOS selection as CocoaPods and SwiftPM.
    result = subprocess.run(
        ["node", str(root / "scripts/prebuilt-config.js"), "--app-root", str(app_root)],
        check=True, stdout=subprocess.PIPE, text=True)
    entries = {entry["name"]: entry for entry in json.loads(result.stdout)["prebuiltFiles"]}
    slices = []
    for name in ("libgodot", "libgodot-cpp"):
        entry = entries[name]
        framework = (root / entry["destination_base_dir"] / name /
                     entry["version"] / (name + ".xcframework"))
        with (framework / "Info.plist").open("rb") as stream:
            libraries = plistlib.load(stream)["AvailableLibraries"]
        simulators = [item for item in libraries
                      if item.get("SupportedPlatform") == "ios" and
                      item.get("SupportedPlatformVariant") == "simulator"]
        matching = [item for item in simulators
                    if set(architectures).issubset(item["SupportedArchitectures"])]
        if len(matching) != 1:
            available = [item["SupportedArchitectures"] for item in simulators]
            raise ValueError(f"{name}: need Simulator {architectures}; available {available}")
        selected = matching[0]
        library = framework / selected["LibraryIdentifier"] / selected["LibraryPath"]
        binary = library / library.stem if library.suffix == ".framework" else library
        if not binary.is_file():
            raise ValueError(f"{name}: missing Simulator binary {binary}")
        actual = subprocess.check_output(
            ["xcrun", "lipo", "-archs", str(binary)], text=True).split()
        if not set(selected["SupportedArchitectures"]).issubset(actual):
            raise ValueError(f"{name}: Info.plist architectures differ from binary {actual}")
        if name == "libgodot":
            engine = binary
        else:
            headers = library.parent / selected["HeadersPath"]
            bindings = verify_create_abi(engine, headers, architectures, root / "ios/GodotModule.mm")
        slices.append(f"{name}: {entry['version']}/{selected['LibraryIdentifier']}")
    for item in slices:
        print(f"{item} {architectures} bindings={bindings} PASS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", action="append", dest="architectures")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--app-root", type=Path,
                        help="App directory containing package.json (default: <root>/example)")
    args = parser.parse_args()
    try:
        verify(args.root, args.architectures or ["arm64"], args.app_root)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"iOS Simulator prebuilt check failed: {error}\n")
