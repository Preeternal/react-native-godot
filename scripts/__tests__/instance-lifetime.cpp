#include "InstanceValues.h"

#include <cassert>
#include <memory>
#include <thread>

int main() {
	const auto owner = std::this_thread::get_id();
	bool bindings = true;
	int destroyed = 0;
	auto makeValue = [&]() {
		return std::shared_ptr<int>(new int(42), [&](int *value) {
			assert(bindings && std::this_thread::get_id() == owner);
			++destroyed;
			delete value;
		});
	};

	rn_godot::InstanceValues<std::shared_ptr<int>> values;
	assert(!values.active(0));
	values.start();
	const auto first = values.current();
	assert(values.active(first));
	const auto collected = values.retain(makeValue());
	const auto held = values.retain(makeValue());
	const auto queued = values.retain(makeValue());
	const auto another = values.retain(makeValue());
	std::thread gc([&]() {
		assert(values.queueRelease(collected));
		assert(!values.queueRelease(another));
	});
	gc.join();
	assert(destroyed == 0);
	values.releasePending();
	assert(!values.find(collected) && destroyed == 2);
	assert(**values.find(held) == 42);
	assert(values.queueRelease(queued));

	values.stop();
	bindings = false;
	assert(!values.active(first) && !values.active(0));
	assert(!values.find(held) && !values.find(queued) && destroyed == 4);
	assert(!values.queueRelease(held));
	values.stop();
	assert(destroyed == 4);

	bindings = true;
	values.start();
	const auto second = values.current();
	assert(!values.active(first) && values.active(second));
	const auto fresh = values.retain(makeValue());
	values.releasePending(); // Delayed wakeup from the first instance.
	assert(!values.queueRelease(collected));
	assert(**values.find(fresh) == 42 && destroyed == 4);
	values.stop();
	bindings = false;
	assert(!values.queueRelease(fresh));
	assert(destroyed == 5);
}
