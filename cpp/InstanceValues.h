#pragma once

#include <atomic>
#include <cstdint>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace rn_godot {

// A JS wrapper may outlive both its engine and the library containing its destructor.
// Only the Godot thread starts/stops instances and releases native values.
template <typename T>
class InstanceValues {
	std::atomic<uint64_t> generation{ 0 };
	uint64_t lastGeneration = 0;
	uint64_t lastId = 0;
	std::mutex mutex;
	std::unordered_map<uint64_t, T> values;
	std::vector<typename decltype(values)::node_type> pending;

public:
	uint64_t current() const {
		return generation.load();
	}

	bool active(uint64_t expected) const {
		return expected != 0 && current() == expected;
	}

	void start() {
		generation.store(++lastGeneration);
	}

	void stop() {
		generation.store(0);
		// Destroy outside the lock, while Godot's bindings are still installed.
		decltype(values) retiring;
		decltype(pending) collected;
		std::lock_guard lock(mutex);
		retiring.swap(values);
		collected.swap(pending);
	}

	uint64_t retain(const T &value) {
		std::lock_guard lock(mutex);
		if (!current()) {
			return 0;
		}
		// Never reuse an ID. A finalizer queued before Stop can run after Start.
		values.try_emplace(++lastId, value);
		return lastId;
	}

	// Borrow only during a Godot call serialized with Stop.
	T *find(uint64_t id) {
		std::lock_guard lock(mutex);
		auto it = values.find(id);
		return it == values.end() ? nullptr : &it->second;
	}

	// GC can collect many wrappers at once. Request one queue wakeup per
	// batch, moving map nodes without copying or destroying their values.
	bool queueRelease(uint64_t id) {
		std::lock_guard lock(mutex);
		auto it = values.find(id);
		if (it == values.end()) {
			return false;
		}
		pending.push_back(values.extract(it));
		return pending.size() == 1;
	}

	void releasePending() {
		decltype(pending) collected;
		std::lock_guard lock(mutex);
		collected.swap(pending);
	}
};

} // namespace rn_godot
