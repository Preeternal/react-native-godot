/**************************************************************************/
/*  GodotModule.cpp                                                       */
/**************************************************************************/
/* Copyright (c) 2024-2025 Slay GmbH                                      */
/*                                                                        */
/* Permission is hereby granted, free of charge, to any person obtaining  */
/* a copy of this software and associated documentation files (the        */
/* "Software"), to deal in the Software without restriction, including    */
/* without limitation the rights to use, copy, modify, merge, publish,    */
/* distribute, sublicense, and/or sell copies of the Software, and to     */
/* permit persons to whom the Software is furnished to do so, subject to  */
/* the following conditions:                                              */
/*                                                                        */
/* The above copyright notice and this permission notice shall be         */
/* included in all copies or substantial portions of the Software.        */
/*                                                                        */
/* THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,        */
/* EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF     */
/* MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. */
/* IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY   */
/* CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,   */
/* TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE      */
/* SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.                 */
/**************************************************************************/

#include "GodotModule.h"
#include "AndroidRendererPolicy.h"
#include <godot_cpp/core/version.hpp>
#define LOG_TAG "GodotModule"
#include "godot-log.h"

#include "libgodot_android.h"
#include "libgodot_jni.h"
#include <godot_cpp/classes/display_server_embedded.hpp>
#include <godot_cpp/classes/gd_extension_manager.hpp>
#include <godot_cpp/classes/rendering_native_surface.hpp>
#include <godot_cpp/classes/rendering_native_surface_android.hpp>
#include <godot_cpp/godot.hpp>

#include <android/choreographer.h>
#include <android/looper.h>
#include <android/native_window.h>
#include <android/native_window_jni.h>
#include <dlfcn.h>

#include <unistd.h>
#include <map>
#include <queue>
#include <string>

static void logCallBack(RNLibGodotLogCallbackData p_data, const char *p_log_message, bool p_err) {
	GodotModule *module = static_cast<GodotModule *>(p_data);
	module->log(p_log_message, p_err);
}

const static char CMD_FUNCTION = 1;
const static char CMD_EXIT = 2;

class AndroidThread {
	std::mutex mutex;
	std::condition_variable started;
	std::queue<std::function<void()>> tasks;
	ALooper *looper = nullptr;
	int function_queue_fd = -1;
	bool quit = false;
	// Keep the worker last so run() cannot access fields before their initialization.
	std::thread thread;

public:
	AndroidThread() :
			thread(&AndroidThread::run, this) {
		std::unique_lock<std::mutex> lock(mutex);
		started.wait(lock, [this]() {
			return function_queue_fd >= 0;
		});
	}

	static int looper_callback(int fd, int events, void *data) {
		char cmd;
		AndroidThread *self = (AndroidThread *)data;
		ssize_t res = read(fd, &cmd, sizeof(cmd));
		if (res < 0) {
			LOGE("Unable to read looper event from pipe: %d", errno);
			return 1;
		}
		if (res == 0) {
			LOGE("End of file event should not happen.");
			return 1;
		}
		if (res != sizeof(cmd)) {
			LOGE("Unable to read command fully from pipe");
			return 1;
		}

		switch (cmd) {
			case CMD_FUNCTION: {
				std::function<void()> task;
				{
					std::lock_guard<std::mutex> lock(self->mutex);
					if (self->tasks.empty()) {
						LOGW("Empty queue when processing CMD_FUNCTION");
						break;
					}
					task = std::move(self->tasks.front());
					self->tasks.pop();
				}
				task();
			} break;
			case CMD_EXIT: {
				self->quit = true;
			} break;
			default: {
				LOGE("Unknown command: %d", cmd);
			}
		}

		return 1;
	}

	bool is_current() const {
		return thread.get_id() == std::this_thread::get_id();
	}

	void enqueue(std::function<void()> f) {
		if (is_current()) {
			f();
			return;
		}
		{
			std::lock_guard<std::mutex> lock(mutex);
			tasks.emplace(f);
		}
		ssize_t res = write(function_queue_fd, &CMD_FUNCTION, sizeof(CMD_FUNCTION));
		if (res < 0) {
			LOGE("Unable to write to pipe: %d", errno);
		}
		if (res != sizeof(CMD_FUNCTION)) {
			LOGE("Unable to write command fully to pipe");
		}
	}

	void run() {
		LOGI("AndroidThread Looper thread started.");
		LibGodot::get_jni_env(); // Force attaching to Java VM
		{
			std::lock_guard<std::mutex> lock(mutex);

			// Prepare Looper
			looper = ALooper_prepare(0);

			// Register callback for function
			int fds[2];
			int res = pipe(fds);
			if (res < 0) {
				LOGE("Unable to create pipe for ALooper: %d", errno);
				return; // TODO: Abort app
			}
			ALooper_addFd(looper, fds[0], ALOOPER_POLL_CALLBACK, ALOOPER_EVENT_INPUT, AndroidThread::looper_callback, this);
			function_queue_fd = fds[1];
			started.notify_all();
		}

		while (!quit) {
			int outFd;
			int outEvents;
			void *outData;
			int res = ALooper_pollOnce(10, &outFd, &outEvents, &outData);
			if (res == ALOOPER_POLL_ERROR) {
				LOGE("ALooper_pollOnce internal error.");
			}
		}

		ALooper_release(looper);
		LOGI("AndroidThread Looper thread exited.");
	}
};

typedef struct FuncData {
	std::function<void()> func;
	jobject ref;
	FuncData() :
			func(nullptr), ref(nullptr) {}
	FuncData(std::function<void()> p_func, jobject p_ref) :
			func(p_func), ref(p_ref) {}
} FuncData;

typedef struct WindowFuncData {
	std::function<void(bool)> func;
	jobject ref;
	WindowFuncData() :
			func(nullptr), ref(nullptr) {}
	WindowFuncData(std::function<void(bool)> p_func, jobject p_ref) :
			func(p_func), ref(p_ref) {}
} WindowFuncData;

struct AndroidPlatformData : PlatformData {
	ANativeWindow *mainNativeWindow = nullptr;
	godot::Ref<godot::RenderingNativeSurface> mainSurface;

	void *handle = nullptr;
	RNLibGodotCreateAndroidFunction func_libgodot_create_godot_instance_android = nullptr;
	RNLibGodotDestroyFunction func_libgodot_destroy_godot_instance = nullptr;
	double contentScaleFactor = 1.0;
	std::map<std::string, WindowFuncData> windowUpdateCallbacks;
	std::map<void *, std::string> handleToWindowName;
	// No frames until React Native reports an active host. This does not start Godot.
	bool in_background = true;
	bool paused = false;
	// Guarded by GodotModule::_mutex; kept pending across pause/resume until consumed.
	bool frameCallbackPending = false;
	uint64_t frameCallbackGeneration = 0;
	AndroidThread thread;
	std::mutex windowUpdateMutex;
	std::mutex createMutex;
};

GodotModule *GodotModule::get_singleton() {
	static GodotModule *singleton = new GodotModule(new AndroidPlatformData());
	return singleton;
}

extern "C" {

static void initialize_default_module(godot::ModuleInitializationLevel p_level) {
	if (p_level != godot::MODULE_INITIALIZATION_LEVEL_SCENE) {
		return;
	}
}

static void uninitialize_default_module(godot::ModuleInitializationLevel p_level) {
	if (p_level != godot::MODULE_INITIALIZATION_LEVEL_SCENE) {
		return;
	}
}

GDExtensionBool GDE_EXPORT gdextension_default_init(GDExtensionInterfaceGetProcAddress p_get_proc_address, GDExtensionClassLibraryPtr p_library, GDExtensionInitialization *r_initialization) {
	godot::GDExtensionBinding::InitObject init_object(p_get_proc_address, p_library, r_initialization);

	init_object.register_initializer(initialize_default_module);
	init_object.register_terminator(uninitialize_default_module);
	init_object.set_minimum_library_initialization_level(godot::MODULE_INITIALIZATION_LEVEL_SCENE);

	return init_object.init();
}
}

using PostFrameCallback64 = void (*)(AChoreographer *, AChoreographer_frameCallback64, void *);

struct FrameCallbackData {
	GodotModule *module;
	uint64_t generation;
};

static void handleFrameCallback(void *data);

static void frameCallback(long, void *data) {
	handleFrameCallback(data);
}

static void frameCallback64(int64_t, void *data) {
	handleFrameCallback(data);
}

static void postFrameCallback(AChoreographer *choreographer, void *data) {
	static auto postFrameCallback64 = reinterpret_cast<PostFrameCallback64>(
			dlsym(RTLD_DEFAULT, "AChoreographer_postFrameCallback64"));
	if (postFrameCallback64 != nullptr) {
		postFrameCallback64(choreographer, frameCallback64, data);
		return;
	}

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
	AChoreographer_postFrameCallback(choreographer, frameCallback, data);
#pragma clang diagnostic pop
}

static void handleFrameCallback(void *data) {
	FrameCallbackData *callback = static_cast<FrameCallbackData *>(data);
	GodotModule *self = callback->module;
	const uint64_t generation = callback->generation;
	delete callback;
	self->iterate(generation);
}

godot::GodotInstance *GodotModule::get_or_create_instance(std::vector<std::string> args) {
	godot::GodotInstance *result = nullptr;
	runOnGodotThread([this, &args, &result]() {
		result = get_or_create_instance_on_godot_thread(std::move(args));
	},
			true);
	return result;
}

godot::GodotInstance *GodotModule::get_or_create_instance_on_godot_thread(std::vector<std::string> args) {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);

	// Make sure that we only run this method once at a time.
	std::lock_guard createLock(data->createMutex);

	{
		std::lock_guard lock(_mutex);
		if (_instance) {
			return _instance;
		}
	}

#if GODOT_VERSION_MAJOR == 4 && GODOT_VERSION_MINOR >= 8
#if defined(RN_GODOT_GLES_ONLY)
	constexpr auto profile = rn_godot::GraphicsProfile::Gles;
#elif defined(RN_GODOT_VULKAN_ONLY)
	constexpr auto profile = rn_godot::GraphicsProfile::Vulkan;
#else
	constexpr auto profile = rn_godot::GraphicsProfile::Standard;
#endif
	const auto renderer = rn_godot::configure_android_renderer(args, profile);
	if (!renderer.error.empty()) {
		LOGE("Invalid Android renderer request: %s", renderer.error.c_str());
		return nullptr;
	}
#endif

	// The host publishes the main surface only after installing the Android JNI services.
	ANativeWindow *mainNativeWindow = LibGodot::get_main_surface();
	if (!mainNativeWindow) {
		LOGE("Android host is not initialized. Retry after the Activity resumes.");
		return nullptr;
	}

	void *handle = nullptr;
	RNLibGodotCreateAndroidFunction create = nullptr;
	RNLibGodotDestroyFunction destroy = nullptr;
#ifndef LIBGODOT_STATIC
	handle = dlopen("libgodot_android.so", RTLD_LAZY | RTLD_LOCAL);
	if (!handle) {
		LOGE("Unable to open libgodot_android.so: %s", dlerror());
		return nullptr;
	}
	create = reinterpret_cast<RNLibGodotCreateAndroidFunction>(dlsym(handle, "libgodot_create_godot_instance_android"));
	destroy = reinterpret_cast<RNLibGodotDestroyFunction>(dlsym(handle, "libgodot_destroy_godot_instance"));
	if (!create || !destroy) {
		LOGE("LibGodot requires both create and destroy symbols");
		dlclose(handle);
		return nullptr;
	}
#else
	create = libgodot_create_godot_instance_android;
	destroy = libgodot_destroy_godot_instance;
#endif

	std::vector<std::string> cmdline{ "apk" };
	for (std::string arg : args) {
		cmdline.push_back(arg);
	}

	std::vector<const char *> cargs{};
	for (const std::string &arg : cmdline) {
		cargs.push_back(arg.c_str());
	}

	GDExtensionObjectPtr instance_ptr = nullptr;
	{
		std::lock_guard lock(_mutex);
		instance_ptr = create(
				static_cast<int>(cargs.size()),
				(char **)cargs.data(),
				gdextension_default_init,
				logCallBack,
				this,
				LibGodot::get_jni_env(),
				LibGodot::get_asset_manager(),
				LibGodot::get_net_utils(),
				LibGodot::get_dir_access_handler(),
				LibGodot::get_file_access_handler(),
				LibGodot::get_godot_io());
	}

	// Raw teardown must work even if godot-cpp cannot bind the returned object.
	// Call only after releasing every local Godot Ref/Variant/Callable.
	auto cleanupFailedCreate = [&]() {
		if (instance_ptr) {
			destroy(instance_ptr);
		}
		godot::GDExtensionBinding::deinit();
		if (handle) {
			dlclose(handle);
		}
	};
	if (!instance_ptr) {
		LOGE("Unable to create GodotInstance");
		cleanupFailedCreate();
		return nullptr;
	}

	godot::GodotInstance *instance = reinterpret_cast<godot::GodotInstance *>(godot::internal::get_object_instance_binding(instance_ptr));
	if (!instance) {
		LOGE("Unable to bind GodotInstance returned by LibGodot");
		cleanupFailedCreate();
		return nullptr;
	}

	// Initialize Android Surface
	uint32_t width = LibGodot::get_main_width();
	uint32_t height = LibGodot::get_main_height();
	if (width == 0 || height == 0) {
		LOGE("Main Android surface is unavailable");
		cleanupFailedCreate();
		return nullptr;
	}

	// TODO: Set main window surface size and position
	// TODO: Get content scale factor from Android
	// data->contentScaleFactor = [[UIScreen mainScreen] scale];
	double contentScaleFactor = 1.0;
	// TODO: Set content scale factor in the surface

	godot::Ref<godot::RenderingNativeSurfaceAndroid> androidSurface = godot::RenderingNativeSurfaceAndroid::create((uint64_t)mainNativeWindow, width, height);
	if (androidSurface.is_null()) {
		LOGE("Unable to create the main Android rendering surface");
		cleanupFailedCreate();
		return nullptr;
	}
	godot::RenderingNativeSurface *ptr = godot::Object::cast_to<godot::RenderingNativeSurface>(androidSurface.ptr());
	godot::Ref<godot::RenderingNativeSurface> nativeSurface(ptr);

	godot::DisplayServerEmbedded::set_native_surface(nativeSurface);

	if (!instance->start()) {
		LOGE("Unable to start GodotInstance");
		godot::DisplayServerEmbedded::set_native_surface(godot::Ref<godot::RenderingNativeSurface>());
		nativeSurface.unref();
		androidSurface.unref();
		cleanupFailedCreate();
		return nullptr;
	}
	bool inBackground;

	{
		std::lock_guard lock(_mutex);

		data->mainNativeWindow = mainNativeWindow;
		data->mainSurface = nativeSurface;
		data->contentScaleFactor = contentScaleFactor;
		data->handle = handle;
		data->func_libgodot_create_godot_instance_android = create;
		data->func_libgodot_destroy_godot_instance = destroy;

		_instance = instance;
		_instanceGeneration.store(++_lastInstanceGeneration);
		inBackground = data->in_background;
	}

	if (inBackground) {
		instance->focus_out();
		instance->pause();
	}
	updateState();
	updateWindows(true);

	return instance;
}

double GodotModule::get_content_scale_factor() {
	std::lock_guard lock(_mutex);
	if (!_instance) {
		return 1.0;
	}

	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);

	return data->contentScaleFactor;
}

void GodotModule::destroy_instance() {
	runOnGodotThread([this]() {
		destroy_instance_on_godot_thread();
	},
			true);
}

void GodotModule::destroy_instance_on_godot_thread() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);

	// Make sure that we only run this method once at a time.
	std::lock_guard createLock(data->createMutex);

	if (!_instance) {
		LOGI("Godot instance is already destroyed.");
		return;
	}

	if (!data->func_libgodot_destroy_godot_instance) {
		LOGE("Missing destroy function for the active Godot instance");
		return;
	}

	{
		std::lock_guard lock(_mutex);

		godot::DisplayServerEmbedded::set_native_surface(godot::Ref<godot::RenderingNativeSurface>(nullptr));
		// The window map owns the ANativeWindow reference returned by
		// ANativeWindow_fromSurface. RenderingNativeSurfaceAndroid keeps only a
		// borrowed pointer, so releasing it here would double-release the map's
		// reference during cleanup.
		data->mainNativeWindow = nullptr;
		data->mainSurface = godot::Ref<godot::RenderingNativeSurface>(nullptr);

		_instanceGeneration.store(0);
		LibGodot::clear_instance_state();
		data->func_libgodot_destroy_godot_instance(_instance->_owner);
		_instance = nullptr;
		godot::GDExtensionBinding::deinit();
		data->frameCallbackGeneration++;
		data->frameCallbackPending = false;

		if (data->handle) {
			dlclose(data->handle);
		}
		data->handle = nullptr;
		data->func_libgodot_create_godot_instance_android = nullptr;
		data->func_libgodot_destroy_godot_instance = nullptr;

		data->paused = false;
	}
}

godot::Ref<godot::RenderingNativeSurface> GodotModule::get_main_rendering_surface() {
	std::lock_guard lock(_mutex);
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	return data->mainSurface;
}
void GodotModule::focus_out() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	{
		std::lock_guard lock(_mutex);
		data->in_background = true;
	}
	data->thread.enqueue([this]() {
		std::lock_guard lock(_mutex);
		if (_instance) {
			_instance->focus_out();
		}
	});
	updateState();
}

void GodotModule::focus_in() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	{
		std::lock_guard lock(_mutex);
		data->in_background = false;
	}
	data->thread.enqueue([this]() {
		std::lock_guard lock(_mutex);
		if (_instance) {
			_instance->focus_in();
		}
	});
	updateState();
}

bool GodotModule::is_paused() {
	std::lock_guard lock(_mutex);
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	return data->paused;
}

void GodotModule::appPause() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	{
		std::lock_guard lock(_mutex);
		if (data->in_background) {
			return;
		}
		data->in_background = true;
	}
	data->thread.enqueue([this]() {
		godot::GodotInstance *instance = get_instance();
		if (instance) {
			instance->focus_out();
			instance->pause();
		}
	});
	updateState();
}

void GodotModule::appResume() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	{
		std::lock_guard lock(_mutex);
		if (!data->in_background) {
			return;
		}
		data->in_background = false;
	}
	data->thread.enqueue([this]() {
		godot::GodotInstance *instance = get_instance();
		if (instance) {
			instance->resume();
			instance->focus_in();
		}
	});
	updateState();
}

void GodotModule::pause() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	{
		std::lock_guard lock(_mutex);
		data->paused = true;
	}
	updateState();
}

void GodotModule::resume() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	{
		std::lock_guard lock(_mutex);
		data->paused = false;
	}
	updateState();
}

void GodotModule::updateState() {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	data->thread.enqueue([this, data]() {
		std::lock_guard lock(_mutex);
		if (!_instance || !_instance->is_started() || data->in_background ||
				data->paused || data->frameCallbackPending) {
			return;
		}

		data->frameCallbackPending = true;
		const uint64_t generation = data->frameCallbackGeneration;
		AChoreographer *choreographer = AChoreographer_getInstance();
		postFrameCallback(choreographer, new FrameCallbackData{ this, generation });
	});
}

class CPPCallable : public godot::CallableCustom {
	//    friend bool javascript_callable_compare_equal_func(const godot::CallableCustom *p_a, const godot::CallableCustom *p_b) {
	//        if (p_a == p_b) return true;
	//        const JavascriptCallable *a = static_cast<const JavascriptCallable *>(p_a);
	//        const JavascriptCallable *b = static_cast<const JavascriptCallable *>(p_b);
	//        return jsi::Function::strictEquals(a->_rt, a->_func, b->_func);
	//    };

	std::function<void(const godot::Variant **, int, godot::Variant &, GDExtensionCallError &)> _func;

public:
	CPPCallable(std::function<void(const godot::Variant **, int, godot::Variant &, GDExtensionCallError &)> f) :
			_func(f) {}

	uint32_t hash() const override {
		return 0; // Use default hash function
	}
	godot::String get_as_text() const override {
		return godot::String("CPPCallable");
	}
	CompareEqualFunc get_compare_equal_func() const override {
		return nullptr;
	}

	CompareLessFunc get_compare_less_func() const override {
		return nullptr;
	}

	bool is_valid() const override {
		return true;
	}
	godot::ObjectID get_object() const override {
		return godot::ObjectID();
	}
	void call(const godot::Variant **p_arguments, int p_argcount, godot::Variant &r_return_value, GDExtensionCallError &r_call_error) const override {
		_func(p_arguments, p_argcount, r_return_value, r_call_error);
		r_call_error.error = GDEXTENSION_CALL_OK;
	}
};

godot::Callable GodotModule::create_callable(std::function<void(const godot::Variant **, int, godot::Variant &, GDExtensionCallError &)> f) {
	return godot::Callable(memnew(CPPCallable(f)));
}

void GodotModule::registerWindowUpdateCallback(std::string name, void *handle, std::function<void(bool)> f, void *ref) {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	std::lock_guard lock(data->windowUpdateMutex);
	LOGD("Registering Window: %p, %s", handle, name.c_str());
	if (data->handleToWindowName.contains(handle)) {
		std::string currentName = data->handleToWindowName[handle];
		if (currentName != name) {
			LOGE("RegisterWindowUpdateCallback: Unable to register a different name for the same handle");
			return;
		}
	} else {
		data->handleToWindowName[handle] = name;
	}
	data->windowUpdateCallbacks[name] = WindowFuncData(f, (jobject)ref);
}

void GodotModule::unregisterWindowUpdateCallback(void *handle) {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	std::lock_guard lock(data->windowUpdateMutex);
	if (data->handleToWindowName.contains(handle)) {
		std::string name = data->handleToWindowName[handle];
		LOGD("Unregistering Window: %p, %s", handle, name.c_str());
		WindowFuncData fd = data->windowUpdateCallbacks[name];
		JNIEnv *env = LibGodot::get_jni_env();
		env->DeleteGlobalRef(fd.ref);
		data->windowUpdateCallbacks.erase(name);
		data->handleToWindowName.erase(handle);
	}
}

void GodotModule::updateWindow(std::string name, bool adding) {
	LibGodot::updateWindow(name);
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	std::function<void(bool)> cb;
	{
		std::lock_guard lock(data->windowUpdateMutex);
		if (!data->windowUpdateCallbacks.contains(name)) {
			return;
		}
		cb = data->windowUpdateCallbacks[name].func;
	}
	cb(true);
}

void GodotModule::updateWindows(bool adding) {
	LibGodot::updateWindows();
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	std::map<std::string, WindowFuncData> callbacks;
	{
		std::lock_guard lock(data->windowUpdateMutex);
		callbacks = data->windowUpdateCallbacks;
	}
	for (const std::pair<std::string, WindowFuncData> elem : callbacks) {
		LOGD("Updating Window: %s", elem.first.c_str());
		elem.second.func(true);
	}
}

void GodotModule::runOnGodotThread(std::function<void()> f, bool wait) {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	// enqueue executes inline on this thread. Bypass the waiting wrapper
	// before it locks its own mutex.
	if (data->thread.is_current()) {
		f();
		return;
	}
	if (wait) {
		std::mutex waitMutex;
		std::condition_variable waitVar;
		bool ready = false;
		std::function<void()> runFunc = [&f, &waitMutex, &waitVar, &ready]() {
			f();
			std::unique_lock<std::mutex> lock(waitMutex);
			ready = true;
			lock.unlock();
			waitVar.notify_one();
		};
		std::unique_lock<std::mutex> lock(waitMutex);
		data->thread.enqueue(runFunc);
		waitVar.wait(lock, [&ready] { return ready; });
	} else {
		data->thread.enqueue(f);
	}
}

void GodotModule::iterate(std::optional<uint64_t> frameGeneration) {
	AndroidPlatformData *data = static_cast<AndroidPlatformData *>(_data);
	godot::GodotInstance *instance = nullptr;
	{
		std::lock_guard lock(_mutex);
		if (frameGeneration && *frameGeneration != data->frameCallbackGeneration) {
			return;
		}
		data->frameCallbackPending = false;
		if (data->in_background || data->paused) {
			return;
		}
		instance = _instance;
	}
	if (instance && instance->is_started()) {
		const jlong token = LibGodot::beginMainFrame();
		instance->iteration();
		if (token) {
			LibGodot::finishMainFrame(token);
		}
		updateState();
	}
}
