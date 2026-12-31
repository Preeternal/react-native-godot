"""Exercise the bridge's actual layout methods on a booted arm64 Simulator."""

import argparse
import subprocess
import tempfile
from pathlib import Path

# Control the resize result and main-queue delivery independently of GPU timing.
FIXTURE = r"""
#import <QuartzCore/QuartzCore.h>
#include <atomic>
#include <cassert>
#include <cmath>
#include <cstdio>
#include <vector>
#undef MAX
namespace godot {
int MAX(int a, int b) { return a > b ? a : b; }
struct Vector2i {
    int x, y;
    bool operator==(const Vector2i &) const = default;
};
struct DisplayServerEmbedded {
    Vector2i size{320, 640};
    int failures = 0, requests = 0;
    static auto get_singleton() { static DisplayServerEmbedded display; return &display; }
    void resize_window(Vector2i next, int id) {
        assert(id == 3);
        ++requests;
        if (failures) --failures;
        else size = next;
    }
    Vector2i window_get_size(int id) { assert(id == 3); return size; }
};
}
struct GodotModule {
    int frames = 0;
    static auto get_singleton() { static GodotModule module; return &module; }
    void runWithInstance(uint64_t, auto task) { task(); }
    void iterate() { ++frames; }
};
struct RTNGodotViewEventEmitter {
    mutable int ready = 0;
    void onSurfaceReady(int) const { ++ready; }
};
int drawableWindowId(uint64_t, int id) { return id; }
std::vector<dispatch_block_t> pending;
void enqueue(dispatch_queue_t, dispatch_block_t block) { pending.push_back(block); }
#define dispatch_async enqueue
void deliver() {
    assert(!pending.empty());
    auto callback = pending.front();
    pending.erase(pending.begin());
    callback();
}
@interface Base : NSObject
@property CGRect bounds;
@end
@implementation Base
- (void)layoutSubviews {}
@end
@interface View : Base {
@public
    CALayer *_renderingLayer;
    RTNGodotViewEventEmitter *_eventEmitter;
    double _contentScaleFactor;
    uint64_t _windowId, _engineGeneration;
    int32_t _displayId;
    std::atomic<uint64_t> _attachmentGeneration, _resizeGeneration;
    godot::Vector2i _lastRequestedPixelSize;
}
@end
@implementation View
- (bool)ownsRenderingLayer { return true; }
"""

CHECKS = r"""
@end
int main() {
    @autoreleasepool {
        auto *view = [View new];
        auto *display = godot::DisplayServerEmbedded::get_singleton();
        auto *module = GodotModule::get_singleton();
        RTNGodotViewEventEmitter events;
        view->_eventEmitter = &events;
        view->_renderingLayer = [CALayer layer];
        view->_displayId = 3;
        view->_contentScaleFactor = 2;
        view.bounds = CGRectMake(0, 0, 160, 250);
        display->failures = 1;
        [view layoutSubviews];
        deliver();
        assert(view->_renderingLayer.hidden && events.ready == 0 && display->requests == 2);
        deliver();
        assert(!view->_renderingLayer.hidden && events.ready == 1 && module->frames == 1);
        [view layoutSubviews];
        assert(pending.empty() && display->requests == 2);

        // Permanent failure must not loop or suppress the next external layout.
        view.bounds = CGRectMake(0, 0, 160, 280);
        display->failures = 2;
        [view layoutSubviews];
        deliver();
        deliver();
        assert(pending.empty() && view->_renderingLayer.hidden && events.ready == 1);
        assert(module->frames == 1 && display->requests == 4);
        [view layoutSubviews];
        deliver();
        assert(!view->_renderingLayer.hidden && events.ready == 2 && display->size.y == 560);

        // A late failure must not reset the cache or retry over a newer request.
        display->failures = 1;
        view.bounds = CGRectMake(0, 0, 160, 290);
        [view layoutSubviews];
        view.bounds = CGRectMake(0, 0, 160, 300);
        [view layoutSubviews];
        deliver();
        assert(pending.size() == 1 && view->_lastRequestedPixelSize.y == 600);
        deliver();
        assert(events.ready == 3 && !view->_renderingLayer.hidden && display->requests == 7);
        // A detached layer must not be revealed by a pending success.
        view.bounds = CGRectMake(0, 0, 160, 320);
        [view layoutSubviews];
        ++view->_attachmentGeneration;
        deliver();
        assert(view->_renderingLayer.hidden && events.ready == 3 && pending.empty());
        // Fabric float points can land just below an integer pixel at Retina scale.
        view->_contentScaleFactor = 3;
        view->_renderingLayer.contentsScale = 3;
        view.bounds = CGRectMake(0, 0, 322, float(1921.0 / 3.0));
        [view layoutSubviews];
        deliver();
        assert(display->size.x == 966 && display->size.y == 1921);
        assert(int(view->_renderingLayer.bounds.size.height * 3) == display->size.y);
        assert(!view->_renderingLayer.hidden && events.ready == 4 && pending.empty());
        std::puts("IOS_SURFACE_RESIZE_OK");
    }
}
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("device", help="Booted Simulator UDID")
    args = parser.parse_args()
    source = (Path(__file__).resolve().parents[2] / "ios/RTNGodotView.mm").read_text()
    start = source.index("- (void)layoutSubviews {")
    methods = source[start : source.index("- (void)forwardTouches:", start)]
    with tempfile.TemporaryDirectory() as directory:
        binary = Path(directory) / "resize"
        compiler = ["xcrun", "--sdk", "iphonesimulator", "clang++"]
        target = ["-target", "arm64-apple-ios15.0-simulator"]
        flags = [
            "-std=c++20",
            "-fobjc-arc",
            "-framework",
            "Foundation",
            "-framework",
            "QuartzCore",
        ]
        subprocess.run(
            [*compiler, *target, *flags, "-x", "objective-c++", "-", "-o", binary],
            input=f"{FIXTURE}\n{methods}\n{CHECKS}",
            text=True,
            check=True,
        )
        subprocess.run(["xcrun", "simctl", "spawn", args.device, binary], check=True)


if __name__ == "__main__":
    main()
