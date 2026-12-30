package com.preeternal.reactnativegodot

import android.annotation.SuppressLint
import android.content.Context
import android.util.Log
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.events.Event

private class SurfaceReadyEvent(surfaceId: Int, tag: Int, private val requestId: Int) :
  Event<SurfaceReadyEvent>(surfaceId, tag) {
  override fun getEventName() = "topSurfaceReady"
  override fun canCoalesce() = false
  override fun getEventData() = Arguments.createMap().apply { putInt("requestId", requestId) }
}

class RTNGodotView(context: Context) : SurfaceView(context), SurfaceHolder.Callback2 {
  private var windowName = ""
  private var firstChange = true
  internal var frameRequest = 0
    set(value) {
      if (field == value) return
      field = value
      if (windowName.isEmpty()) RTNLibGodot.getInstance().requestFrame(this)
    }

  internal fun notifySurfaceReady() {
    UIManagerHelper.getEventDispatcher(context as ReactContext)?.dispatchEvent(
      SurfaceReadyEvent(UIManagerHelper.getSurfaceId(this), id, frameRequest),
    )
  }

  private var doubleTap = false
  private val gestureDetector = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(event: MotionEvent): Boolean = true
    override fun onDoubleTap(event: MotionEvent): Boolean {
      doubleTap = true
      return true
    }
  })

  init {
    layoutParams = ViewGroup.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT,
    )
    // The embedded Godot buffer is a child SurfaceControl. Keep it above the
    // opaque React Native activity surface; default SurfaceView ordering leaves
    // the rendered frame underneath the app canvas.
    setZOrderMediaOverlay(true)
    holder.addCallback(this)
  }

  fun setWindowName(newWindowName: String?) {
    val name = newWindowName ?: ""
    if (windowName == name) return
    if (!firstChange) RTNLibGodot.getInstance().removeWindow(windowName, this)
    windowName = name
    if (!firstChange) {
      val frame = holder.surfaceFrame
      RTNLibGodot.getInstance().updateWindow(name, this, frame.width(), frame.height(), firstChange = true)
    }
  }

  override fun surfaceRedrawNeeded(surfaceHolder: SurfaceHolder) {
    Log.i(TAG, "surfaceRedrawNeeded: $windowName ${surfaceHolder.surface}")
  }

  override fun surfaceCreated(surfaceHolder: SurfaceHolder) {
    firstChange = true
    Log.i(TAG, "surfaceCreated: $windowName ${surfaceHolder.surface}")
  }

  override fun surfaceChanged(
    surfaceHolder: SurfaceHolder,
    format: Int,
    width: Int,
    height: Int,
  ) {
    Log.i(TAG, "surfaceChanged: $windowName ${surfaceHolder.surface} $format $width $height")
    if (width <= 0 || height <= 0) return
    RTNLibGodot.getInstance().updateWindow(windowName, this, width, height, firstChange)
    firstChange = false
  }

  override fun surfaceDestroyed(surfaceHolder: SurfaceHolder) {
    Log.i(TAG, "surfaceRemoved: $windowName ${surfaceHolder.surface}")
    if (firstChange) return
    firstChange = true
    RTNLibGodot.getInstance().removeWindow(windowName, this)
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    val host = RTNLibGodot.getInstance()
    if (windowName.isNotEmpty() && !host.ownsNamedWindow(windowName, this)) return true
    if (event.actionMasked == MotionEvent.ACTION_DOWN) doubleTap = false
    gestureDetector.onTouchEvent(event)
    val positions = FloatArray(event.pointerCount * 6)
    for (index in 0 until event.pointerCount) {
      val offset = index * 6
      positions[offset] = event.getPointerId(index).toFloat()
      positions[offset + 1] = event.getX(index)
      positions[offset + 2] = event.getY(index)
      positions[offset + 3] = event.getPressure(index)
      val tilt = event.getAxisValue(MotionEvent.AXIS_TILT, index)
      val orientation = event.getOrientation(index)
      positions[offset + 4] = -kotlin.math.sin(orientation) * kotlin.math.sin(tilt)
      positions[offset + 5] = kotlin.math.cos(orientation) * kotlin.math.sin(tilt)
    }
    host.dispatchTouchEvent(
      windowName,
      event.actionMasked,
      event.getPointerId(event.actionIndex),
      event.pointerCount,
      positions,
      doubleTap,
    )
    return true
  }

  companion object {
    private const val TAG = "RTNGodotView"
  }
}
