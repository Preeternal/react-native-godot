const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Apple renderer defaults and explicit requests match the target policy', (t) => {
    const compiler = [process.env.CXX, 'clang++', 'c++']
        .filter(Boolean)
        .find((candidate) => spawnSync(candidate, ['--version']).status === 0);
    if (!compiler) return t.skip('A C++20 compiler is unavailable');
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), 'godot-renderer-policy-')
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const source = path.join(directory, 'policy.cpp');
    fs.writeFileSync(
        source,
        `
#include "AppleRendererPolicy.h"
#include <cassert>
using rn_godot::select_apple_renderer;
using rn_godot::AppleRendererTarget;
constexpr AppleRendererTarget phone{false, true, true};
constexpr AppleRendererTarget debug{true, true, true};
constexpr AppleRendererTarget release{true, false, true};
constexpr AppleRendererTarget legacy{true, true, false};
constexpr auto device = select_apple_renderer(phone);
static_assert(select_apple_renderer({false, false, true}).driver == "metal");
static_assert(select_apple_renderer(debug).driver == "opengl3_angle");
static_assert(select_apple_renderer(debug, "", "gl_compatibility").driver == "opengl3_angle");
static_assert(select_apple_renderer(debug, "opengl3").driver == "opengl3");
static_assert(select_apple_renderer(legacy).driver == "opengl3");
static_assert(!select_apple_renderer(legacy, "opengl3_angle").error.empty());
static_assert(!select_apple_renderer(phone, "opengl3_angle").error.empty());
static_assert(!select_apple_renderer({false, false, true}, "opengl3_angle").error.empty());
static_assert(!select_apple_renderer(debug, "opengl3_angle", "mobile").error.empty());
static_assert(device.driver == "metal" && device.method == "mobile" && device.error.empty());
constexpr auto simulator = select_apple_renderer(release);
static_assert(simulator.driver == "opengl3" && simulator.method == "gl_compatibility" && simulator.error.empty());
static_assert(!select_apple_renderer(debug, "metal", "mobile").error.empty());
static_assert(!select_apple_renderer(debug, "metal").error.empty());
static_assert(select_apple_renderer(phone, "opengl3").method == "gl_compatibility");
static_assert(select_apple_renderer(phone, "", "gl_compatibility").driver == "opengl3");
static_assert(select_apple_renderer(phone, "metal", "forward_plus").error.empty());
static_assert(!select_apple_renderer(phone, "metal", "gl_compatibility").error.empty());
static_assert(!select_apple_renderer(debug, "opengl3", "mobile").error.empty());
static_assert(select_apple_renderer(debug, "opengl3_angle").method == "gl_compatibility");
static_assert(select_apple_renderer(phone, "vulkan", "mobile").driver == "vulkan");

int main() {
    using rn_godot::configure_apple_renderer;
    std::vector<std::string> args{"--path", "scene"};
    auto result = configure_apple_renderer(args, debug);
    assert(result.error.empty() && result.requested_driver.empty());
    assert((args == std::vector<std::string>{"--path", "scene", "--rendering-driver", "opengl3_angle", "--rendering-method", "gl_compatibility"}));
    args = {"--rendering-driver=opengl3"};
    result = configure_apple_renderer(args, debug);
    assert(result.error.empty() && result.requested_driver == "opengl3");
    assert((args == std::vector<std::string>{"--rendering-driver", "opengl3", "--rendering-method", "gl_compatibility"}));
    args = {"--rendering-driver", "opengl3_angle"};
    auto original = args;
    assert(!configure_apple_renderer(args, legacy).error.empty() && args == original);
    args = {"--rendering-driver", "--rendering-method=mobile"};
    assert(!configure_apple_renderer(args, debug).error.empty());
}
`
    );
    const binary = path.join(directory, 'policy');
    const result = spawnSync(
        compiler,
        [
            '-std=c++20',
            '-o',
            binary,
            '-I',
            path.resolve(__dirname, '../../cpp'),
            source,
        ],
        { encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const run = spawnSync(binary, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.error?.message ?? run.stderr);
});
