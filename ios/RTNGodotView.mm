/**************************************************************************/
/*  RTNGodotView.mm                                                       */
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

#import <React/RCTLog.h>
#import <React/RCTUIManager.h>

#include <bitset>
#include <cmath>
#include <memory>

#include <godot_cpp/classes/display_server_embedded.hpp>
#include <godot_cpp/classes/engine.hpp>
#include <godot_cpp/classes/godot_instance.hpp>
#include <godot_cpp/classes/input.hpp>
#include <godot_cpp/classes/input_event_screen_drag.hpp>
#include <godot_cpp/classes/input_event_screen_touch.hpp>
#include <godot_cpp/classes/main_loop.hpp>
#include <godot_cpp/classes/rendering_native_surface.hpp>
#include <godot_cpp/classes/rendering_native_surface_apple.hpp>
#include <godot_cpp/classes/scene_tree.hpp>
#include <godot_cpp/classes/window.hpp>
#include <godot_cpp/core/math.hpp>
#include <godot_cpp/godot.hpp>
#include <godot_cpp/variant/utility_functions.hpp>

#include "GodotModule.h"

#import "RTNGodotView.h"

#import <react/renderer/components/RTNGodotSpec/ComponentDescriptors.h>
#import <react/renderer/components/RTNGodotSpec/EventEmitters.h>
#import <react/renderer/components/RTNGodotSpec/Props.h>
#import <react/renderer/components/RTNGodotSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

static const int MAX_TOUCH_COUNT = 32;

static NSHashTable<UIView *> *_views = [NSHashTable weakObjectsHashTable];
static __weak UIView *_currentView = nil;

// Resolve the captured Window on the Godot thread before routing input or resize.
static int32_t drawableWindowId(uint64_t objectId, int32_t expectedId = -1) {
	auto *window = godot::Object::cast_to<godot::Window>(godot::UtilityFunctions::instance_from_id(objectId));
	auto *server = godot::DisplayServerEmbedded::get_singleton();
	// An embedded child reports its parent's ID. The 4.7.2 server cannot
	// look up attached instance IDs for native subwindows.
	const int32_t id = window && !window->is_embedded() ? window->get_window_id() : -1;
	return server && id >= 0 && (expectedId < 0 || id == expectedId) && server->window_can_draw(id) ? id : -1;
}

static void sendTouch(int32_t windowId, int index, godot::Vector2 position, bool pressed, bool doubleTap, bool canceled) {
	godot::Ref<godot::InputEventScreenTouch> event;
	event.instantiate();
	event->set_window_id(windowId);
	event->set_index(index);
	event->set_position(position);
	event->set_pressed(pressed);
	event->set_double_tap(doubleTap);
	event->set_canceled(canceled);
	godot::Input::get_singleton()->parse_input_event(event);
}

@interface RTNGodotView () <RCTRTNGodotViewViewProtocol>
- (void)invalidateAttachment;
- (bool)ownsRenderingLayer;
- (void)addToGodotView;
- (void)removeFromGodotView:(bool)addAfter unregister:(bool)unregister;
@end
@implementation RTNGodotView {
	NSString *_windowName;
	CALayer *_renderingLayer;
	uint64_t _windowId;
	// Replacing a surface changes its display ID without changing the Window object.
	int32_t _displayId;
	uint64_t _engineGeneration;
	double _contentScaleFactor;
	UITouch *_touches[MAX_TOUCH_COUNT];
	// UIKit can reuse an index before Godot processes its press. Only the Godot
	// thread reads or changes these bits, scoped to a single attachment.
	std::shared_ptr<std::bitset<MAX_TOUCH_COUNT>> _forwardedTouches;
	bool _propsUpdated;
	bool _instanceCallbackRegistered;
	bool _isMounted;
	std::atomic<uint64_t> _attachmentGeneration;
	std::atomic<uint64_t> _resizeGeneration;
	godot::Vector2i _lastRequestedPixelSize;
}

+ (BOOL)shouldBeRecycled {
	return NO;
}

+ (void)removeMainLayerFromGodotView:(RTNGodotView *)view promote:(bool)promote {
	// The module has already cleared its layer on Stop. The view owns this reference.
	CALayer *mainLayer = view->_renderingLayer;
	if (promote) {
		[_views removeObject:view];
	}
	if (_currentView != view) {
		return;
	}
	if (mainLayer.superlayer == view.layer) {
		[mainLayer removeFromSuperlayer];
	}
	// Keep the preferred host across Stop/Start, regardless of callback order.
	if (!promote) {
		return;
	}
	_currentView = nil;
	const uint64_t generation = GodotModule::get_singleton()->get_instance_generation();
	for (RTNGodotView *nextView in _views.allObjects) {
		if (!nextView->_isMounted || nextView->_engineGeneration != generation ||
				generation == 0 || !nextView->_renderingLayer) {
			continue;
		}
		[nextView invalidateAttachment];
		_currentView = nextView;
		// The departing host may not have received the new engine's layer yet.
		CALayer *nextLayer = nextView->_renderingLayer;
		[CATransaction begin];
		[CATransaction setDisableActions:YES];
		nextLayer.hidden = YES;
		[nextView.layer addSublayer:nextLayer];
		[CATransaction commit];
		nextView->_lastRequestedPixelSize = godot::Vector2i();
		[nextView setNeedsLayout];
		break;
	}
}

+ (void)addMainLayer:(CALayer *)mainLayer toGodotView:(RTNGodotView *)view {
	const bool newHost = ![_views containsObject:view];
	[_views addObject:view];
	if (_currentView && _currentView != view && !newHost) {
		return;
	}
	if (_currentView && _currentView != view) {
		[(RTNGodotView *)_currentView invalidateAttachment];
	}
	[CATransaction begin];
	[CATransaction setDisableActions:YES];
	[mainLayer removeFromSuperlayer];
	[view.layer addSublayer:mainLayer];
	mainLayer.hidden = YES;
	[CATransaction commit];
	_currentView = view;
}

- (instancetype)init {
	if (self = [super init]) {
		// Fabric requires the component's own default props before the first update.
		static const auto defaultProps = std::make_shared<const RTNGodotViewProps>();
		_props = defaultProps;
		[self setDefaultValues];
	}
	return self;
}

- (void)setDefaultValues {
	while (self.subviews.firstObject) {
		[self.subviews.firstObject removeFromSuperview];
	}
	self.multipleTouchEnabled = YES;

	_renderingLayer = nil;
	_windowId = 0;
	_engineGeneration = 0;
	_contentScaleFactor = 1.0;
	_propsUpdated = false;
	_instanceCallbackRegistered = false;
	_windowName = @"";
	_isMounted = false;
	_attachmentGeneration = 0;
	_resizeGeneration = 0;
	_lastRequestedPixelSize = godot::Vector2i();
}

//Setter method
- (void)setWindowName:(NSString *)n {
	if (n == nil) {
		n = @"";
	}
	if ([_windowName isEqualToString:n]) {
		return;
	}

	NSLog(@"Setting windowName to: %@", n);
	if (_isMounted) {
		[self removeFromGodotView:false unregister:true];
	}
	_windowName = n;
	if (_isMounted) {
		[self addToGodotView];
	}
}

//Getter method
- (NSString *)windowName {
	NSLog(@"Returning windowName: %@", _windowName);
	return _windowName;
}

- (void)setNeedsLayout {
	[super setNeedsLayout];
	[self invalidateIntrinsicContentSize];
}

- (CGSize)intrinsicContentSize {
	return [self sizeThatFits:CGSizeMake(CGFLOAT_MAX, CGFLOAT_MAX)];
}

- (void)dealloc {
	if (_instanceCallbackRegistered) {
		GodotModule::get_singleton()->unregisterWindowUpdateCallback((__bridge void *)self);
	}
	if ([NSThread isMainThread]) {
		[RTNGodotView removeMainLayerFromGodotView:self promote:true];
	}
}

- (void)invalidateAttachment {
	++_attachmentGeneration;
	++_resizeGeneration;
	for (int i = 0; i < MAX_TOUCH_COUNT; ++i) {
		_touches[i] = nil;
	}
	auto forwarded = std::move(_forwardedTouches);
	const uint64_t windowId = _windowId;
	if (!forwarded || !windowId) {
		return;
	}
	const int32_t expectedId = _displayId;
	GodotModule::get_singleton()->runWithInstance(_engineGeneration, [windowId, expectedId, forwarded]() {
		if (forwarded->none()) {
			return;
		}
		const int32_t displayId = drawableWindowId(windowId, expectedId);
		if (displayId >= 0) {
			for (int index = 0; index < MAX_TOUCH_COUNT; ++index) {
				if (forwarded->test(index)) {
					sendTouch(displayId, index, {}, false, false, true);
				}
			}
		}
	});
}

- (bool)ownsRenderingLayer {
	return _isMounted && _windowId && _renderingLayer &&
			_engineGeneration != 0 &&
			_engineGeneration == GodotModule::get_singleton()->get_instance_generation() &&
			_renderingLayer.superlayer == self.layer &&
			(![@"" isEqualToString:_windowName] || _currentView == self);
}

- (void)addToGodotView {
	if (!_isMounted) {
		return;
	}
	auto *module = GodotModule::get_singleton();
	if (!_instanceCallbackRegistered) {
		__weak RTNGodotView *weakSelf = self;
		module->registerWindowUpdateCallback([_windowName UTF8String], (__bridge void *)self, [weakSelf](bool adding) {
			const uint64_t generation = GodotModule::get_singleton()->get_instance_generation();
			dispatch_async(dispatch_get_main_queue(), ^{
				RTNGodotView *view = weakSelf;
				if (!view){ return;
}
				if (adding) {
					if (generation == GodotModule::get_singleton()->get_instance_generation()){ [view addToGodotView];
}
				} else if (view->_engineGeneration == generation) {
					[view removeFromGodotView:false unregister:false];
				}
			}); }, nullptr);
		_instanceCallbackRegistered = true;
	}
	const uint64_t engineGeneration = module->get_instance_generation();
	if (_engineGeneration && _engineGeneration != engineGeneration) {
		[self removeFromGodotView:false unregister:false];
	}
	if (!engineGeneration || (_windowId && !_windowName.length)) {
		return;
	}
	if (_windowId) {
		// An explicit update can arrive while the stopped layer is still mounted.
		const uint64_t windowId = _windowId;
		const int32_t expectedId = _displayId;
		const uint64_t attachmentGeneration = _attachmentGeneration.load();
		module->runWithInstance(engineGeneration, [=]() {
			if (self->_attachmentGeneration.load() != attachmentGeneration || drawableWindowId(windowId, expectedId) >= 0) {
				return;
			}
			dispatch_async(dispatch_get_main_queue(), ^{
				if (self->_attachmentGeneration.load() == attachmentGeneration && engineGeneration == module->get_instance_generation()) {
					[self removeFromGodotView:true unregister:false];
				}
			});
		});
		return;
	}
	const uint64_t attachmentGeneration = ++_attachmentGeneration;
	const std::string windowName = [_windowName UTF8String];
	const CGSize initialSize = self.bounds.size;
	module->runWithInstance(engineGeneration, [=]() {
		if (self->_attachmentGeneration.load() != attachmentGeneration) {
			return;
		}
		auto *tree = godot::Object::cast_to<godot::SceneTree>(godot::Engine::get_singleton()->get_main_loop());
		if (!tree) {
			return;
		}
		auto *window = windowName.empty() ? tree->get_root() : godot::Object::cast_to<godot::Window>(tree->get_root()->find_child(godot::String::utf8(windowName.c_str()), true, false));
		if (!window) {
			return;
		}
		const uint64_t windowId = window->get_instance_id();
		int32_t displayId = 0;
		const double scale = module->get_content_scale_factor();
		CALayer *layer = nil;
		if (windowName.empty()) {
			layer = (__bridge CALayer *)module->get_main_rendering_layer();
		} else {
			godot::Ref<godot::RenderingNativeSurfaceApple> surface = window->get_native_surface();
			// A failed detach retains the stopped surface. A different surface
			// makes Godot retry detach. Preserve a hidden surface awaiting first show.
			const bool pendingShow = !window->is_visible() && window->get_window_id() < 0;
			if (surface.is_null() || (!pendingShow && drawableWindowId(windowId) < 0)) {
				surface = godot::RenderingNativeSurfaceApple::create(0);
				if (surface.is_null()) {
					return;
				}
				layer = (__bridge CALayer *)(void *)surface->get_layer();
				layer.bounds = CGRectMake(0, 0, godot::MAX(1, initialSize.width), godot::MAX(1, initialSize.height));
				layer.anchorPoint = CGPointZero;
				layer.position = CGPointZero;
				layer.contentsScale = scale;
				window->set_native_surface(surface);
			} else {
				layer = (__bridge CALayer *)(void *)surface->get_layer();
			}
			window->set_visible(true);
			godot::Ref<godot::RenderingNativeSurfaceApple> accepted = window->get_native_surface();
			displayId = drawableWindowId(windowId);
			if (displayId < 0 || accepted.is_null() || (__bridge CALayer *)(void *)accepted->get_layer() != layer) {
				return;
			}
			__weak RTNGodotView *weakSelf = self;
			godot::Callable exited = module->create_callable([=](const godot::Variant **, int, godot::Variant &, GDExtensionCallError &) {
				dispatch_async(dispatch_get_main_queue(), ^{
					RTNGodotView *view = weakSelf;
					if (view && view->_engineGeneration == engineGeneration &&
							view->_attachmentGeneration.load() == attachmentGeneration && view->_windowId == windowId) {
						[view removeFromGodotView:false unregister:false];
					}
				});
			});
			window->connect("tree_exited", exited);
		}
		if (!layer) {
			return;
		}
		// Only retain a CALayer across the UI handoff, never a Godot binding/Ref.
		dispatch_async(dispatch_get_main_queue(), ^{
			if (!self->_isMounted || self->_attachmentGeneration.load() != attachmentGeneration ||
					engineGeneration != module->get_instance_generation()) {
				return;
			}
			self->_windowId = windowId;
			self->_displayId = displayId;
			self->_engineGeneration = engineGeneration;
			self->_contentScaleFactor = scale;
			self->_renderingLayer = layer;
			self->_lastRequestedPixelSize = godot::Vector2i();
			if (windowName.empty()) {
				[RTNGodotView addMainLayer:layer toGodotView:self];
			} else {
				[self.layer addSublayer:layer];
				layer.hidden = YES;
			}
			[self setNeedsLayout];
		});
	});
}

- (void)removeFromGodotView:(bool)addAfter unregister:(bool)unregister {
	// All callers are on the main queue; teardown callbacks carry their old engine generation.
	[self invalidateAttachment];
	if (unregister) {
		GodotModule::get_singleton()->unregisterWindowUpdateCallback((__bridge void *)self);
		_instanceCallbackRegistered = false;
	}
	if ([@"" isEqualToString:_windowName]) {
		[RTNGodotView removeMainLayerFromGodotView:self promote:unregister];
	} else if (_renderingLayer.superlayer == self.layer) {
		[_renderingLayer removeFromSuperlayer];
	}
	_windowId = 0;
	_engineGeneration = 0;
	_renderingLayer = nil;
	_lastRequestedPixelSize = godot::Vector2i();
	if (addAfter) {
		[self addToGodotView];
	}
}

- (void)layoutSubviews {
	[super layoutSubviews];
	[self resizeRenderingLayerWithRetry:YES];
}

- (void)resizeRenderingLayerWithRetry:(BOOL)canRetry {
	if (![self ownsRenderingLayer]) {
		return;
	}

	CGSize renderingSize = self.bounds.size;
	if (renderingSize.width <= 0 || renderingSize.height <= 0) {
		return;
	}

	double contentScaleFactor = _contentScaleFactor;
	uint64_t windowId = _windowId;
	const int32_t expectedId = _displayId;
	godot::Vector2i pixelSize(
			godot::MAX(1, (int32_t)std::lround(renderingSize.width * contentScaleFactor)),
			godot::MAX(1, (int32_t)std::lround(renderingSize.height * contentScaleFactor)));

	[CATransaction begin];
	[CATransaction setDisableActions:YES];
	// Fabric passes fractional points as floats. EAGL truncates the drawable
	// size, so use the exact pixel grid requested from the display server.
	_renderingLayer.frame = CGRectMake(0, 0, pixelSize.x / contentScaleFactor, pixelSize.y / contentScaleFactor);
	[CATransaction commit];

	if (_lastRequestedPixelSize == pixelSize) {
		return;
	}

	_lastRequestedPixelSize = pixelSize;
	const uint64_t attachmentGeneration = _attachmentGeneration.load();
	const uint64_t resizeGeneration = ++_resizeGeneration;
	CALayer *renderingLayer = _renderingLayer;

	[CATransaction begin];
	[CATransaction setDisableActions:YES];
	renderingLayer.hidden = YES;
	[CATransaction commit];

	const uint64_t engineGeneration = _engineGeneration;
	GodotModule::get_singleton()->runWithInstance(engineGeneration, [=]() {
		if (self->_attachmentGeneration.load() != attachmentGeneration || self->_resizeGeneration.load() != resizeGeneration) {
			return;
		}
		const int32_t displayId = drawableWindowId(windowId, expectedId);
		bool resized = false;
		if (displayId >= 0) {
			auto *display = godot::DisplayServerEmbedded::get_singleton();
			display->resize_window(pixelSize, displayId);
			// resize_window returns void and can leave the previous drawable size on failure.
			resized = display->window_get_size(displayId) == pixelSize;
			if (resized) {
				// CPU submission does not guarantee GPU presentation.
				GodotModule::get_singleton()->iterate();
			}
		}
		dispatch_async(dispatch_get_main_queue(), ^{
			if (![self ownsRenderingLayer] ||
					self->_attachmentGeneration.load() != attachmentGeneration ||
					self->_resizeGeneration.load() != resizeGeneration ||
					self->_windowId != windowId ||
					self->_renderingLayer != renderingLayer) {
				return;
			}

			if (!resized) {
				self->_lastRequestedPixelSize = godot::Vector2i();
				if (canRetry) {
					[self resizeRenderingLayerWithRetry:NO];
				}
				return;
			}

			[CATransaction begin];
			[CATransaction setDisableActions:YES];
			renderingLayer.hidden = NO;
			[CATransaction commit];

			if (self->_eventEmitter) {
				static_cast<const RTNGodotViewEventEmitter &>(*self->_eventEmitter).onSurfaceReady({});
			}
		});
	});
}

- (void)forwardTouches:(NSSet<UITouch *> *)touches phase:(UITouchPhase)phase {
	if (![self ownsRenderingLayer]) {
		return;
	}
	const uint64_t windowId = _windowId;
	const int32_t expectedId = _displayId;
	const uint64_t attachmentGeneration = _attachmentGeneration.load();
	const CGRect frame = _renderingLayer.frame;
	const double scale = _contentScaleFactor;
	for (UITouch *touch in touches) {
		const CGPoint point = [touch locationInView:self];
		const bool began = phase == UITouchPhaseBegan;
		if (began && !CGRectContainsPoint(frame, point)) {
			continue;
		}
		// Never assign a new index to a trailing move/end after a host change.
		int index = 0;
		UITouch *target = began ? nil : touch;
		while (index < MAX_TOUCH_COUNT && _touches[index] != target) {
			++index;
		}
		if (index == MAX_TOUCH_COUNT) {
			continue;
		}
		const bool finished = phase == UITouchPhaseEnded || phase == UITouchPhaseCancelled;
		_touches[index] = finished ? nil : touch;
		if (!_forwardedTouches) {
			_forwardedTouches = std::make_shared<std::bitset<MAX_TOUCH_COUNT>>();
		}
		const auto forwarded = _forwardedTouches;
		const godot::Vector2 position((point.x - frame.origin.x) * scale, (point.y - frame.origin.y) * scale);
		const bool doubleTap = began && touch.tapCount > 1;
		godot::Vector2 relative, tilt;
		float pressure = 0;
		if (phase == UITouchPhaseMoved) {
			const CGPoint previous = [touch previousLocationInView:self];
			relative = godot::Vector2((point.x - previous.x) * scale, (point.y - previous.y) * scale);
			const CGVector azimuth = [touch azimuthUnitVectorInView:self];
			tilt = godot::Vector2(azimuth.dx, azimuth.dy) * std::cos(touch.altitudeAngle);
			pressure = touch.maximumPossibleForce > 0 ? touch.force / touch.maximumPossibleForce : 0;
		}
		GodotModule::get_singleton()->runWithInstance(_engineGeneration, [=]() {
			// On detach the queued cancellation owns all outstanding presses.
			if (self->_attachmentGeneration.load() != attachmentGeneration || (!began && !forwarded->test(index))) {
				return;
			}
			const int32_t displayId = drawableWindowId(windowId, expectedId);
			if (finished) {
				forwarded->reset(index);
			}
			if (displayId < 0) {
				return;
			}
			if (began || finished) {
				if (began) {
					forwarded->set(index);
				}
				sendTouch(displayId, index, position, began, doubleTap, phase == UITouchPhaseCancelled);
				return;
			}
			godot::Ref<godot::InputEventScreenDrag> drag;
			drag.instantiate();
			drag->set_window_id(displayId);
			drag->set_index(index);
			drag->set_position(position);
			drag->set_relative(relative);
			drag->set_screen_relative(relative);
			drag->set_pressure(pressure);
			drag->set_tilt(tilt);
			godot::Input::get_singleton()->parse_input_event(drag);
		});
	}
}

- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
	[self forwardTouches:touches phase:UITouchPhaseBegan];
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
	[self forwardTouches:touches phase:UITouchPhaseMoved];
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
	[self forwardTouches:touches phase:UITouchPhaseEnded];
}

- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
	[self forwardTouches:touches phase:UITouchPhaseCancelled];
}

- (void)willMoveToSuperview:(UIView *)newSuperview {
	[super willMoveToSuperview:newSuperview];
	NSLog(@"RTNGodotView: %@ will move to superview %@", self, newSuperview);
	_isMounted = newSuperview != nil;
	if (newSuperview == nil) {
		[self removeFromGodotView:false unregister:true];
	} else {
		[self addToGodotView];
	}
}

- (void)updateProps:(Props::Shared const &)props oldProps:(Props::Shared const &)oldProps {
	[super updateProps:props oldProps:oldProps];

	// Handle your props here
	if (props != nullptr &&
			(oldProps == nullptr ||
					std::static_pointer_cast<RTNGodotViewProps const>(oldProps)->windowName !=
							std::static_pointer_cast<RTNGodotViewProps const>(props)->windowName)) {
		const auto &newViewProps = *std::static_pointer_cast<RTNGodotViewProps const>(props);
		[self setWindowName:[NSString stringWithUTF8String:newViewProps.windowName.c_str()]];
	}
}

- (void)didMoveToSuperview {
	[super didMoveToSuperview];
	NSLog(@"RTNGodotView: %@ did move to superview %@", self, self.superview);
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
	return concreteComponentDescriptorProvider<RTNGodotViewComponentDescriptor>();
}

@end
