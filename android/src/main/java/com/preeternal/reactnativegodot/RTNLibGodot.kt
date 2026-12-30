package com.preeternal.reactnativegodot

import android.app.Activity
import android.content.res.AssetManager
import android.graphics.PixelFormat
import android.util.DisplayMetrics
import android.util.Log
import android.view.Surface
import android.view.SurfaceControl
import com.facebook.react.bridge.UiThreadUtil
import org.godotengine.godot.io.directory.DirectoryAccessHandler
import org.godotengine.godot.io.file.FileAccessHandler
import org.godotengine.godot.plugin.GodotPlugin
import org.godotengine.godot.utils.GodotNetUtils

class RTNLibGodot private constructor() {
  private class WindowSurfaceData(
    val control: SurfaceControl,
    var width: Int,
    var height: Int,
  ) {
    val surface = Surface(control)
  }

  private val frames = MainSurfaceFrames<RTNGodotView>()
  private val namedWindows = NamedWindowOwners<RTNGodotView>()

  internal fun ownsNamedWindow(name: String, view: RTNGodotView) = namedWindows.owns(name, view)

  internal fun requestFrame(view: RTNGodotView) {
    val window = mainWindow ?: return
    updateWindow("", view, window.width, window.height, firstChange = false, requestChanged = true)
  }

  internal fun updateWindow(
    name: String,
    view: RTNGodotView,
    width: Int,
    height: Int,
    firstChange: Boolean,
    requestChanged: Boolean = false,
  ) {
    if (name.isNotEmpty()) {
      if (!namedWindows.attach(name, view, firstChange)) return
      updateWindowNative(name, view.holder.surface, width, height, 0)
      return
    }
    val token = frames.attach(view, view.frameRequest, firstChange) ?: return
    val window = checkNotNull(mainWindow)
    Log.i(TAG, "Attach/resize ${view.id} ${width}x$height request=${view.frameRequest} token=$token")
    SurfaceControl.Transaction().use { transaction ->
      if (firstChange) {
        transaction.reparent(window.control, view.surfaceControl)
        transaction.setLayer(window.control, 1)
      }
      // Keep already visible content during a resize-only transition.
      if (firstChange || requestChanged) transaction.setVisibility(window.control, false)
      if (window.width != width || window.height != height) {
        transaction.setBufferSize(window.control, width, height)
        window.width = width
        window.height = height
      }
      transaction.apply()
    }
    updateWindowNative(name, window.surface, width, height, token)
  }

  internal fun removeWindow(name: String, view: RTNGodotView) {
    if (name.isEmpty()) {
      if (!frames.detach(view)) return
      Log.i(TAG, "Detach ${view.id} request=${view.frameRequest}")
      val window = checkNotNull(mainWindow)
      SurfaceControl.Transaction().use { transaction ->
        transaction.reparent(window.control, null)
        transaction.setVisibility(window.control, false)
        transaction.apply()
      }
    } else if (!namedWindows.detach(name, view)) {
      // The replacement may still be queued when the old SurfaceHolder goes away.
      waitForWindowUpdatesNative()
      return
    }
    removeWindowNative(name)
  }

  private fun reveal(token: Long, engine: Long) {
    if (!isCurrentEngineNative(engine)) return
    val view = frames.consume(token) ?: return
    if (!view.holder.surface.isValid) return
    SurfaceControl.Transaction().use { transaction ->
      transaction.setVisibility(checkNotNull(mainWindow).control, true)
      transaction.apply()
    }
    Log.i(TAG, "Reveal ${view.id} request=${view.frameRequest} token=$token")
    view.notifySurfaceReady()
  }

  @Synchronized
  fun init(newActivity: Activity?) {
    hostActivity = newActivity ?: hostActivity
    if (inited) return
    val currentActivity = hostActivity
    if (currentActivity == null) {
      Log.e(TAG, "Activity not set, abort init")
      return
    }

    val metrics = DisplayMetrics()
    @Suppress("DEPRECATION")
    currentActivity.windowManager.defaultDisplay.getMetrics(metrics)
    val control = SurfaceControl.Builder()
      .setBufferSize(metrics.widthPixels, metrics.heightPixels)
      .setFormat(PixelFormat.RGBA_8888)
      .setName("Godot main")
      .build()
    mainWindow = WindowSurfaceData(control, metrics.widthPixels, metrics.heightPixels)

    // Embedded creation owns the engine. Do not call Godot.initEngine(), which
    // initializes a second engine through the standalone Android JNI API.
    val context = currentActivity.applicationContext
    initialize(
      context.assets,
      GodotNetUtils(context),
      DirectoryAccessHandler(context),
      FileAccessHandler(context),
      RTNGodotIO(context) { hostActivity },
      checkNotNull(mainWindow).surface,
      metrics.widthPixels,
      metrics.heightPixels,
    )
    inited = true
  }

  fun shutdown() {
    if (inited) {
      cleanup()
      inited = false
    }
  }

  @Deprecated("Standalone Godot Android plugins are not supported by the embedded engine")
  fun addHostPlugin(plugin: GodotPlugin) {
    throw UnsupportedOperationException("Cannot register standalone Android plugin: ${plugin.javaClass.name}")
  }

  private external fun isCurrentEngineNative(engine: Long): Boolean
  private external fun updateWindowNative(name: String, surface: Surface, width: Int, height: Int, token: Long)
  private external fun removeWindowNative(name: String)
  private external fun waitForWindowUpdatesNative()

  private external fun cleanup()

  external fun dispatchTouchEvent(
    windowName: String,
    event: Int,
    pointer: Int,
    pointerCount: Int,
    positions: FloatArray,
    doubleTap: Boolean,
  )

  external fun dispatchMouseEvent(
    windowName: String,
    event: Int,
    buttonMask: Int,
    x: Float,
    y: Float,
    deltaX: Float,
    deltaY: Float,
    doubleClick: Boolean,
    sourceMouseRelative: Boolean,
    pressure: Float,
    tiltX: Float,
    tiltY: Float,
  )

  companion object {
    private const val TAG = "LibGodot"
    private var inited = false
    @Volatile private var hostActivity: Activity? = null

    private val INSTANCE = RTNLibGodot()
    private var mainWindow: WindowSurfaceData? = null

    @JvmStatic
    fun getInstance(): RTNLibGodot = INSTANCE

    @JvmStatic
    private fun onMainFrameDrawn(token: Long, engine: Long) {
      UiThreadUtil.runOnUiThread { INSTANCE.reveal(token, engine) }
    }

    @JvmStatic
    private external fun initialize(
      assetManager: AssetManager,
      netUtils: GodotNetUtils,
      directoryAccessHandler: DirectoryAccessHandler,
      fileAccessHandler: FileAccessHandler,
      io: RTNGodotIO,
      mainSurface: Surface,
      width: Int,
      height: Int,
    )

    @JvmStatic
    private external fun registerWindowUpdateCallbackNative(
      name: String,
      handle: Any,
      runnable: Runnable,
    )

    @JvmStatic
    private external fun unregisterWindowUpdateCallbackNative(handle: Any)
  }
}
