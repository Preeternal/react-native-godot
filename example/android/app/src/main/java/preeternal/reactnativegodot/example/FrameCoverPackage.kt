package preeternal.reactnativegodot.example

import android.view.View
import androidx.core.view.OneShotPreDrawListener
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.Event

class FrameCoverPackage : ReactPackage {
  override fun createViewManagers(reactContext: ReactApplicationContext): List<FrameCoverManager> =
    listOf(FrameCoverManager())
}

private class CoverCommitted(surfaceId: Int, tag: Int, private val requestId: Int) :
  Event<CoverCommitted>(surfaceId, tag) {
  override fun getEventName() = "topCoverCommitted"
  override fun canCoalesce() = false
  override fun getEventData() = Arguments.createMap().apply { putInt("requestId", requestId) }
}

class FrameCoverManager : SimpleViewManager<View>() {
  override fun getName() = "ExampleFrameCover"

  override fun createViewInstance(context: ThemedReactContext) = View(context)

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf("topCoverCommitted" to mapOf("registrationName" to "onCoverCommitted"))

  @ReactProp(name = "requestId")
  fun setRequestId(view: View, requestId: Int) {
    if (requestId <= 0) return
    // Layout alone can still leave the old SurfaceView exposed during detach.
    OneShotPreDrawListener.add(view) {
      val tag = view.id
      view.viewTreeObserver.registerFrameCommitCallback {
        if (view.isAttachedToWindow && view.id == tag) {
          UIManagerHelper.getEventDispatcher(view.context as ReactContext)?.dispatchEvent(
            CoverCommitted(UIManagerHelper.getSurfaceId(view), tag, requestId),
          )
        }
      }
    }
    view.invalidate()
  }
}
