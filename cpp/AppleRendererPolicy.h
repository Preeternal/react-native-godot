#pragma once

#include "RendererArguments.h"

namespace rn_godot {

struct AppleRendererTarget {
	bool simulator;
	bool debug;
	bool simulator_angle;
	GraphicsProfile profile = GraphicsProfile::Standard;
};

// Choose before engine creation; an unsupported explicit request never retries.
constexpr RendererSelection select_apple_renderer(AppleRendererTarget target,
		std::string_view driver = {}, std::string_view method = {}) {
	if (driver.empty()) {
		if (target.simulator) {
			driver = target.debug && target.simulator_angle ? "opengl3_angle" : "opengl3";
		} else {
			driver = target.profile == GraphicsProfile::Gles || method == "gl_compatibility" ? "opengl3" : "metal";
		}
	}
	const bool opengl = driver == "opengl3" || driver == "opengl3_angle";
	if (!opengl && driver != "metal") {
		return {driver, method, "Unsupported iOS rendering driver. Use opengl3, metal on a supported device, or opengl3_angle on a supported Simulator."};
	}
	if (method.empty()) {
		method = opengl ? "gl_compatibility" : "mobile";
	}
	if (driver == "opengl3_angle" && (!target.simulator || !target.simulator_angle)) {
		return {driver, method, "opengl3_angle requires an ANGLE-enabled iOS Simulator SDK. Use opengl3 for system OpenGL ES."};
	}
	if (target.simulator && driver == "metal") {
		return {driver, method, "Metal is unavailable in this iOS Simulator slice. Use opengl3/gl_compatibility, or an iPhone/iPad device for Metal."};
	}
	if (!target.simulator && target.profile == GraphicsProfile::Gles && driver != "opengl3") {
		return {driver, method, "The iOS GLES-only SDK requires opengl3/gl_compatibility."};
	}
	if (!target.simulator && target.profile == GraphicsProfile::Metal && driver != "metal") {
		return {driver, method, "The iOS Metal-only SDK requires metal/mobile or metal/forward_plus."};
	}
	if (opengl && method != "gl_compatibility") {
		return {driver, method, "OpenGL rendering requires gl_compatibility."};
	}
	if (driver == "metal" && method != "mobile" && method != "forward_plus") {
		return {driver, method, "Metal rendering requires mobile or forward_plus."};
	}
	return {driver, method, {}};
}

inline RendererArguments configure_apple_renderer(std::vector<std::string> &args, AppleRendererTarget target) {
	return configure_renderer(args, [target](std::string_view driver, std::string_view method) {
		return select_apple_renderer(target, driver, method);
	});
}

} // namespace rn_godot
