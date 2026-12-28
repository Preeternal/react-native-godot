package com.preeternal.reactnativegodot

// UI-thread only. The same SurfaceControl and dimensions can survive a new host.
internal class MainSurfaceFrames<T : Any> {
  private var owner: T? = null
  private var generation = 0L
  private var pending = 0L

  fun attach(view: T, requestId: Int, firstChange: Boolean): Long? {
    if (!firstChange && view !== owner) return null
    owner = view
    pending = if (requestId < 0) 0L else ++generation
    return pending
  }

  fun detach(view: T): Boolean {
    if (view !== owner) return false
    owner = null
    pending = 0L
    return true
  }

  fun consume(token: Long): T? {
    if (token == 0L || token != pending) return null
    pending = 0L
    return owner
  }
}
