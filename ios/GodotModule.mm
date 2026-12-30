/**************************************************************************/
/*  GodotModule.mm                                                        */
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

#import "GodotModule.h"
#import <UIKit/UIKit.h>

#define LOG_TAG "GodotModule"
#include "godot-log.h"

#include <godot_cpp/classes/display_server_embedded.hpp>
#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/gd_extension_manager.hpp>
#include <godot_cpp/classes/rendering_native_surface.hpp>
#include <godot_cpp/classes/rendering_native_surface_apple.hpp>
#include <godot_cpp/core/version.hpp>
#include <godot_cpp/godot.hpp>

#include <dlfcn.h>

#include <algorithm>
#include <map>
#include <mutex>
#include <string>
#include <vector>

#include "../cpp/AppleRendererPolicy.h"
#include "../cpp/LibGodotABI.h"
#include <TargetConditionals.h>

static constexpr NSInteger kGodotMaxFramesPerSecond = 60;

static NSInteger getGodotPreferredFramesPerSecond() {
	godot::Engine *engine = godot::Engine::get_singleton();
	if (!engine) {
		return kGodotMaxFramesPerSecond;
	}

	const int32_t configuredMaxFps = engine->get_max_fps();
	if (configuredMaxFps <= 0) {
		return kGodotMaxFramesPerSecond;
	}

	const NSInteger requestedFramesPerSecond = static_cast<NSInteger>(configuredMaxFps);
	return std::min(requestedFramesPerSecond, kGodotMaxFramesPerSecond);
}

static void configureGodotDisplayLink(CADisplayLink *displayLink) {
	const NSInteger preferredFramesPerSecond = getGodotPreferredFramesPerSecond();
	if (@available(iOS 15.0, *)) {
		// Apple gives 30 Hz and 60 Hz special priority for games. Allowing the
		// system to fall back to 30 Hz also handles thermal and power policies
		// more gracefully than demanding an exact 60 Hz cadence.
		const NSInteger minimumFramesPerSecond =
				std::min<NSInteger>(30, preferredFramesPerSecond);
		displayLink.preferredFrameRateRange = CAFrameRateRangeMake(
				minimumFramesPerSecond,
				preferredFramesPerSecond,
				preferredFramesPerSecond);
	} else {
		displayLink.preferredFramesPerSecond = preferredFramesPerSecond;
	}
}

@interface GodotThread : NSObject

// Method to start the thread and run loop
- (void)start;

// Method to submit blocks to the background thread for execution
- (void)performBlock:(void (^)(void))block waitUntilDone:(bool)wait;

- (void)scheduleBlock:(void (^)(void))block;

- (void)step:(CADisplayLink *)sender;

@end

@interface GodotThread ()

// Strong reference to the thread
@property(nonatomic, strong) NSThread *thread;

// Run loop source and port
@property(nonatomic, strong) NSPort *runLoopPort;

@end

@implementation GodotThread

// Method to start the background thread
- (void)start {
	self.thread = [[NSThread alloc] initWithTarget:self selector:@selector(threadEntryPoint) object:nil];
	self.thread.qualityOfService = NSQualityOfServiceUserInteractive;
	[self.thread start];
}

// Entry point of the background thread
- (void)threadEntryPoint {
	@autoreleasepool {
		// Set up the run loop
		self.runLoopPort = [NSPort port];
		[[NSRunLoop currentRunLoop] addPort:self.runLoopPort forMode:NSDefaultRunLoopMode];

		// Keep the run loop running
		[[NSRunLoop currentRunLoop] run];
	}
}

// Method to perform a block on the background thread
- (void)performBlock:(void (^)(void))block waitUntilDone:(bool)wait {
	if (!block) {
		return;
	}

	// Ensure the block is executed on the background thread
	if ([[NSThread currentThread] isEqual:self.thread]) {
		block();
	} else {
		[self performSelector:@selector(executeBlock:) onThread:self.thread withObject:[block copy] waitUntilDone:wait];
	}
}

- (void)scheduleBlock:(void (^)(void))block {
	if (!block) {
		return;
	}

	[self performSelector:@selector(executeBlock:) onThread:self.thread withObject:[block copy] waitUntilDone:FALSE];
}

// Helper method to execute the block on the background thread
- (void)executeBlock:(void (^)(void))block {
	block();
}

- (void)step:(CADisplayLink *)sender {
	GodotModule::get_singleton()->iterate();
}

@end

struct ApplePlatformData : PlatformData {
	CALayer *mainWindowLayer;
	godot::Ref<godot::RenderingNativeSurface> mainSurface;
	CGFloat contentScaleFactor = 1.0;
	CADisplayLink *displayLink = nullptr;
	bool in_background = true;
	bool paused = false;
	void *handle = nullptr;
	RNLibGodotCreateFunction func_libgodot_create_godot_instance = nullptr;
	RNLibGodotDestroyFunction func_libgodot_destroy_godot_instance = nullptr;

	struct WindowCallback {
		std::string name;
		std::function<void(bool)> callback;
	};
	std::map<void *, WindowCallback> windowUpdateCallbacks;
	std::mutex windowUpdateMutex;
	std::mutex createMutex;
	GodotThread *thread = nil;

	ApplePlatformData() {
		thread = [[GodotThread alloc] init];
		[thread start];
	}
};

GodotModule *GodotModule::get_singleton() {
	static GodotModule *singleton = new GodotModule(new ApplePlatformData());
	return singleton;
}

// The engine/module is process-wide, so these observers survive JS reloads too.
static void observeApplicationLifecycle(GodotModule *module) {
	static dispatch_once_t once;
	dispatch_once(&once, ^{
		void (^install)(void) = ^{
			NSNotificationCenter *center = [NSNotificationCenter defaultCenter];
			static NSArray *observers;
			observers = @[
				[center addObserverForName:UIApplicationWillResignActiveNotification
									object:nil
									 queue:[NSOperationQueue mainQueue]
								usingBlock:^(NSNotification *notification) {
									module->appPause();
								}],
				[center addObserverForName:UIApplicationDidBecomeActiveNotification
									object:nil
									 queue:[NSOperationQueue mainQueue]
								usingBlock:^(NSNotification *notification) {
									module->appResume();
								}],
				[center addObserverForName:UIApplicationWillTerminateNotification
									object:nil
									 queue:nil
								usingBlock:^(NSNotification *notification) {
									if ([NSProcessInfo processInfo].iOSAppOnMac) {
										// Finish engine cleanup before exit runs LibGodot's static destructors.
										module->destroy_instance();
									}
								}]
			];
			if ([UIApplication sharedApplication].applicationState == UIApplicationStateActive) {
				module->appResume();
			} else {
				module->appPause();
			}
		};
		if ([NSThread isMainThread]) {
			install();
		} else {
			dispatch_sync(dispatch_get_main_queue(), install);
		}
	});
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

static void logCallBack(RNLibGodotLogCallbackData p_data, const char *p_log_message, bool p_err) {
	if (p_err) {
		LOGE("%s", p_log_message);
	} else {
		LOGI("%s", p_log_message);
	}
	GodotModule *gm = (GodotModule *)p_data;
	gm->log(p_log_message, p_err);
}

GDExtensionBool GDE_EXPORT gdextension_default_init(GDExtensionInterfaceGetProcAddress p_get_proc_address, GDExtensionClassLibraryPtr p_library, GDExtensionInitialization *r_initialization) {
	godot::GDExtensionBinding::InitObject init_object(p_get_proc_address, p_library, r_initialization);

	init_object.register_initializer(initialize_default_module);
	init_object.register_terminator(uninitialize_default_module);
	init_object.set_minimum_library_initialization_level(godot::MODULE_INITIALIZATION_LEVEL_SCENE);

	return init_object.init();
}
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
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);

	// Make sure that we only run this method once at a time.
	std::lock_guard createLock(data->createMutex);

	{
		std::lock_guard lock(_mutex);
		if (_instance) {
			return _instance;
		}
	}

	// The SDK uses template_release for both app configurations.
#if defined(DEBUG) && DEBUG
	constexpr bool debug = true;
#else
	constexpr bool debug = false;
#endif
#if defined(RN_GODOT_SIMULATOR_ANGLE) && GODOT_VERSION_MAJOR == 4 && GODOT_VERSION_MINOR >= 8
	constexpr bool simulator_angle = true;
#else
	constexpr bool simulator_angle = false;
#endif
#if defined(RN_GODOT_GLES_ONLY)
	constexpr auto profile = rn_godot::GraphicsProfile::Gles;
#elif defined(RN_GODOT_METAL_ONLY)
	constexpr auto profile = rn_godot::GraphicsProfile::Metal;
#else
	constexpr auto profile = rn_godot::GraphicsProfile::Standard;
#endif
	const auto renderer = rn_godot::configure_apple_renderer(args, {TARGET_OS_SIMULATOR, debug, simulator_angle, profile});
	if (!renderer.error.empty()) {
		LOGE("Invalid iOS renderer request: %s", renderer.error.c_str());
		return nullptr;
	}
	LOGI("iOS renderer target=%s requested=%s/%s selected=%s/%s",
			TARGET_OS_SIMULATOR ? "simulator" : "device",
			renderer.requested_driver.empty() ? "default" : renderer.requested_driver.c_str(),
			renderer.requested_method.empty() ? "default" : renderer.requested_method.c_str(),
			renderer.driver.c_str(), renderer.method.c_str());
	observeApplicationLifecycle(this);

	void *handle = dlopen("libgodot.framework/libgodot", RTLD_LAZY | RTLD_LOCAL | RTLD_FIRST);
	if (!handle) {
		NSLog(@"Unable to open libgodot.framework: %s", dlerror());
		return nullptr;
	}
	// The former five-argument name has only three arguments in 4.8.
	// Choose the ABI at compile time. Never fall back when a 4.8 symbol is missing.
	auto create = reinterpret_cast<RNLibGodotCreateFunction>(dlsym(handle, "libgodot_create_godot_instance_with_logger"));
#if GODOT_VERSION_MAJOR == 4 && GODOT_VERSION_MINOR == 7 && GODOT_VERSION_PATCH == 2
	// Only the pinned 4.7.2 SDK uses the original five-argument entry point.
	create = create ? nullptr : reinterpret_cast<RNLibGodotCreateFunction>(dlsym(handle, "libgodot_create_godot_instance"));
#endif
	auto destroy = reinterpret_cast<RNLibGodotDestroyFunction>(dlsym(handle, "libgodot_destroy_godot_instance"));
	if (!create || !destroy) {
		NSLog(@"Incompatible LibGodot SDK for %d.%d bindings: expected matching create with logger and destroy exports", GODOT_VERSION_MAJOR, GODOT_VERSION_MINOR);
		dlclose(handle);
		return nullptr;
	}

	godot::GodotInstance *instance = nullptr;

	std::vector<std::string> cmdline{ [[[NSBundle mainBundle] executablePath] UTF8String] };
	for (const std::string &arg : args) {
		cmdline.push_back(arg);
	}

	std::vector<const char *> cargs{};
	for (const std::string &arg : cmdline) {
		cargs.push_back(arg.c_str());
	}

	GDExtensionObjectPtr instance_ptr = create(
			static_cast<int>(cargs.size()),
			(char **)cargs.data(),
			gdextension_default_init,
			logCallBack,
			this);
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
		NSLog(@"Unable to create GodotInstance");
		cleanupFailedCreate();
		return nullptr;
	}

	instance = reinterpret_cast<godot::GodotInstance *>(godot::internal::get_object_instance_binding(instance_ptr));
	if (!instance) {
		NSLog(@"Unable to bind GodotInstance returned by LibGodot");
		cleanupFailedCreate();
		return nullptr;
	}

	CGRect screen = [[UIScreen mainScreen] bounds];
	CGFloat contentScaleFactor = [[UIScreen mainScreen] scale];

	LOGI("Initialize Main Window Layer on the main thread");

	// Godot automatically creates the correct type of layer based on the selected rendering driver
	godot::Ref<godot::RenderingNativeSurfaceApple> appleSurface = godot::RenderingNativeSurfaceApple::create(0);
	if (appleSurface.is_null()) {
		NSLog(@"Unable to create the main Apple rendering surface");
		cleanupFailedCreate();
		return nullptr;
	}
	CALayer __block *mainWindowLayer = (__bridge CALayer *)(void *)appleSurface->get_layer();
	mainWindowLayer.bounds = CGRectMake(0, 0, screen.size.width, screen.size.height);
	mainWindowLayer.position = CGPointMake(0, 0);
	mainWindowLayer.anchorPoint = CGPointMake(0, 0);
	mainWindowLayer.contentsScale = contentScaleFactor;

	godot::RenderingNativeSurface *ptr = godot::Object::cast_to<godot::RenderingNativeSurface>(appleSurface.ptr());
	godot::Ref<godot::RenderingNativeSurface> nativeSurface(ptr);

	godot::DisplayServerEmbedded::set_native_surface(nativeSurface);

	if (!instance->start()) {
		NSLog(@"Unable to start GodotInstance");
		godot::DisplayServerEmbedded::set_native_surface(godot::Ref<godot::RenderingNativeSurface>());
		nativeSurface.unref();
		appleSurface.unref();
		cleanupFailedCreate();
		return nullptr;
	}
	bool inBackground;

	{
		std::lock_guard lock(_mutex);

		data->mainWindowLayer = mainWindowLayer;
		data->mainSurface = nativeSurface;
		data->contentScaleFactor = contentScaleFactor;
		data->handle = handle;
		data->func_libgodot_create_godot_instance = create;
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

	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);

	return data->contentScaleFactor;
}

void GodotModule::destroy_instance() {
	runOnGodotThread([this]() {
		destroy_instance_on_godot_thread();
	},
			true);
}

void GodotModule::destroy_instance_on_godot_thread() {
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);

	// Make sure that we only run this method once at a time.
	std::lock_guard createLock(data->createMutex);

	if (!_instance) {
		NSLog(@"Godot instance is already destroyed.");
		return;
	}

	if (!data->func_libgodot_destroy_godot_instance) {
		NSLog(@"Missing destroy function for the active Godot instance");
		return;
	}

	{
		std::lock_guard lock(_mutex);

		[data->displayLink removeFromRunLoop:[NSRunLoop currentRunLoop] forMode:NSRunLoopCommonModes];
		data->displayLink = nil;

		updateWindows(false);
		_instanceGeneration.store(0);

		godot::DisplayServerEmbedded::set_native_surface(godot::Ref<godot::RenderingNativeSurface>(nullptr));
		data->mainWindowLayer = nil;
		data->mainSurface = godot::Ref<godot::RenderingNativeSurface>(nullptr);

		data->func_libgodot_destroy_godot_instance(_instance->_owner);
		_instance = nullptr;
		godot::GDExtensionBinding::deinit();

		dlclose(data->handle);
		data->handle = nullptr;
		data->func_libgodot_create_godot_instance = nullptr;
		data->func_libgodot_destroy_godot_instance = nullptr;
		data->paused = false;
	}
}

godot::Ref<godot::RenderingNativeSurface> GodotModule::get_main_rendering_surface() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	return data->mainSurface;
}

void *GodotModule::get_main_rendering_layer() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	return (__bridge void *)data->mainWindowLayer;
}

void GodotModule::focus_out() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	data->in_background = true;
	[data->thread scheduleBlock:^{
		std::lock_guard lock(_mutex);
		if (_instance) {
			_instance->focus_out();
		}
	}];
	updateState();
}

void GodotModule::focus_in() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	data->in_background = false;
	[data->thread scheduleBlock:^{
		std::lock_guard lock(_mutex);
		if (_instance) {
			_instance->focus_in();
		}
	}];
	updateState();
}

bool GodotModule::is_paused() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	return data->paused;
}

void GodotModule::appPause() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	if (data->in_background) {
		return;
	}
	UIBackgroundTaskIdentifier bgTask = [[UIApplication sharedApplication] beginBackgroundTaskWithExpirationHandler:^{

	}];
	data->in_background = true;
	[data->thread scheduleBlock:^{
		godot::GodotInstance *instance = get_instance();
		if (instance) {
			instance->focus_out();
			instance->pause();
		}
		[[UIApplication sharedApplication] endBackgroundTask:bgTask];
	}];
	updateState();
}

void GodotModule::appResume() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	if (!data->in_background) {
		return;
	}
	data->in_background = false;
	[data->thread scheduleBlock:^{
		godot::GodotInstance *instance = get_instance();
		if (instance) {
			instance->resume();
			instance->focus_in();
		}
	}];
	updateState();
}

void GodotModule::pause() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	data->paused = true;
	updateState();
}

void GodotModule::resume() {
	std::lock_guard lock(_mutex);
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	data->paused = false;
	updateState();
}

void GodotModule::updateState() {
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	[data->thread scheduleBlock:^{
		std::lock_guard lock(_mutex);
		ApplePlatformData *threadData = static_cast<ApplePlatformData *>(_data);
		if (!_instance) {
			return;
		}
		if (threadData->in_background || threadData->paused) {
			if (threadData->displayLink) {
				threadData->displayLink.paused = true;
				[threadData->displayLink invalidate];
				threadData->displayLink = nil;
			}
		} else if (!threadData->displayLink) {
			threadData->displayLink = [CADisplayLink displayLinkWithTarget:threadData->thread
																  selector:@selector(step:)];
			configureGodotDisplayLink(threadData->displayLink);
			[threadData->displayLink addToRunLoop:[NSRunLoop currentRunLoop]
										  forMode:NSRunLoopCommonModes];
		}
	}];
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
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	std::lock_guard lock(data->windowUpdateMutex);
	data->windowUpdateCallbacks[handle] = { std::move(name), std::move(f) };
}

void GodotModule::unregisterWindowUpdateCallback(void *handle) {
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	std::lock_guard lock(data->windowUpdateMutex);
	data->windowUpdateCallbacks.erase(handle);
}

void GodotModule::updateWindow(std::string name, bool adding) {
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	std::vector<std::function<void(bool)>> callbacks;
	{
		std::lock_guard lock(data->windowUpdateMutex);
		for (const auto &[handle, entry] : data->windowUpdateCallbacks) {
			if (entry.name == name) {
				callbacks.push_back(entry.callback);
			}
		}
	}
	for (const auto &callback : callbacks) {
		callback(adding);
	}
}

void GodotModule::updateWindows(bool adding) {
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	std::vector<std::function<void(bool)>> callbacks;
	{
		std::lock_guard lock(data->windowUpdateMutex);
		for (const auto &[handle, entry] : data->windowUpdateCallbacks) {
			callbacks.push_back(entry.callback);
		}
	}
	for (const auto &callback : callbacks) {
		callback(adding);
	}
}

void GodotModule::runOnGodotThread(std::function<void()> f, bool wait) {
	ApplePlatformData *data = static_cast<ApplePlatformData *>(_data);
	[data->thread
			 performBlock:^{
				 f();
			 }
			waitUntilDone:wait];
}

void GodotModule::iterate(std::optional<uint64_t> frameGeneration) {
	(void)frameGeneration;
	godot::GodotInstance *instance = nullptr;
	{
		std::lock_guard lock(_mutex);
		instance = _instance;
	}
	if (instance && instance->is_started()) {
		instance->iteration();
	}
}
