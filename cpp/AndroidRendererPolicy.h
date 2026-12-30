#pragma once

#include "RendererArguments.h"

namespace rn_godot {

constexpr RendererSelection select_android_renderer(GraphicsProfile profile, std::string_view driver, std::string_view method) {
	// Standard Android builds let Godot read project.godot when no driver is requested.
	if (driver.empty() && profile == GraphicsProfile::Standard) {
		if (!method.empty() && method != "mobile" && method != "forward_plus" && method != "gl_compatibility") {
			return {driver, method, "Android rendering requires gl_compatibility, mobile or forward_plus."};
		}
		return {driver, method, {}};
	}
	if (driver.empty()) {
		driver = profile == GraphicsProfile::Gles ? "opengl3" : "vulkan";
	}
	if (profile == GraphicsProfile::Gles && driver != "opengl3") {
		return {driver, method, "The Android GLES-only SDK requires opengl3/gl_compatibility."};
	}
	if (profile == GraphicsProfile::Vulkan && driver != "vulkan") {
		return {driver, method, "The Android Vulkan-only SDK requires vulkan/mobile or vulkan/forward_plus."};
	}
	if (driver == "opengl3" && (method.empty() || method == "gl_compatibility")) {
		return {driver, "gl_compatibility", {}};
	}
	if (driver == "vulkan" && (method.empty() || method == "mobile" || method == "forward_plus")) {
		return {driver, method.empty() ? "mobile" : method, {}};
	}
	return {driver, method, "Use opengl3/gl_compatibility or vulkan with mobile or forward_plus on Android."};
}

inline RendererArguments configure_android_renderer(std::vector<std::string> &args, GraphicsProfile profile) {
	return configure_renderer(args, [profile](std::string_view driver, std::string_view method) {
		return select_android_renderer(profile, driver, method);
	});
}

} // namespace rn_godot
