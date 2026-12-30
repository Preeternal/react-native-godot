#pragma once

#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace rn_godot {

enum class GraphicsProfile { Standard, Gles, Metal, Vulkan };

struct RendererSelection {
	std::string_view driver;
	std::string_view method;
	std::string_view error;
};

struct RendererArguments {
	std::string requested_driver;
	std::string requested_method;
	std::string driver;
	std::string method;
	std::string error;
};

template <class Select>
inline RendererArguments configure_renderer(std::vector<std::string> &args, Select select) {
	RendererArguments result;
	std::vector<std::string> normalized;
	bool has_driver = false;
	bool has_method = false;
	size_t i = 0;
	for (; i < args.size() && args[i] != "--" && args[i] != "++"; ++i) {
		bool is_driver = args[i] == "--rendering-driver" || args[i].starts_with("--rendering-driver=");
		bool is_method = args[i] == "--rendering-method" || args[i].starts_with("--rendering-method=");
		if (!is_driver && !is_method) {
			normalized.push_back(args[i]);
			continue;
		}
		const std::string option = is_driver ? "--rendering-driver" : "--rendering-method";
		std::string value;
		if (args[i] == option) {
			if (i + 1 == args.size() || args[i + 1] == "++" || args[i + 1].starts_with("--")) {
				result.error = option + " requires a value.";
				return result;
			}
			value = args[++i];
		} else {
			value = args[i].substr(option.size() + 1);
		}
		if (value.empty()) {
			result.error = option + " requires a value.";
			return result;
		}
		if (is_driver ? has_driver : has_method) {
			result.error = option + " must be specified only once.";
			return result;
		}
		if (is_driver) {
			has_driver = true;
			result.requested_driver = value;
		} else {
			has_method = true;
			result.requested_method = value;
		}
		normalized.insert(normalized.end(), {option, value});
	}
	const auto selection = select(result.requested_driver, result.requested_method);
	result.driver = selection.driver;
	result.method = selection.method;
	result.error = selection.error;
	if (!result.error.empty()) {
		return result;
	}
	if (!has_driver && !result.driver.empty()) normalized.insert(normalized.end(), {"--rendering-driver", result.driver});
	if (!has_method && !result.method.empty()) normalized.insert(normalized.end(), {"--rendering-method", result.method});
	normalized.insert(normalized.end(), args.begin() + i, args.end());
	args = std::move(normalized);
	return result;
}

} // namespace rn_godot
