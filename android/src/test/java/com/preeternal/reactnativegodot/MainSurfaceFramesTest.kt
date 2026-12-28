package com.preeternal.reactnativegodot

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class MainSurfaceFramesTest {
  private val frames = MainSurfaceFrames<Any>()
  private val a = Any()
  private val b = Any()

  @Test
  fun sameSizeReplacementIgnoresLateDetachAndFrame() {
    val old = checkNotNull(frames.attach(a, 1, firstChange = true))
    val current = checkNotNull(frames.attach(b, 2, firstChange = true))
    assertNull(frames.attach(a, 1, firstChange = false))
    assertFalse(frames.detach(a))
    assertNull(frames.consume(old))
    assertSame(b, frames.consume(current))
    assertNull(frames.consume(current))
  }

  @Test
  fun resizeInvalidatesPreviousDrawEvenForTheSameRequest() {
    val first = checkNotNull(frames.attach(a, 1, firstChange = true))
    val resized = checkNotNull(frames.attach(a, 1, firstChange = false))
    assertNull(frames.consume(first))
    assertSame(a, frames.consume(resized))
  }

  @Test
  fun waitingForContentCancelsPreviousRequestOnTheSameView() {
    val first = checkNotNull(frames.attach(a, 1, firstChange = true))
    val held = checkNotNull(frames.attach(a, -1, firstChange = false))
    assertNull(frames.consume(first))
    assertNull(frames.consume(held))
    val ready = checkNotNull(frames.attach(a, 2, firstChange = false))
    assertSame(a, frames.consume(ready))
  }

  @Test
  fun readyBeforeSurfaceWaitsForTheFirstAttach() {
    assertNull(frames.attach(a, 3, firstChange = false))
    val current = checkNotNull(frames.attach(a, 3, firstChange = true))
    assertSame(a, frames.consume(current))
  }

  @Test
  fun automaticModeSurvivesDetachAndReattach() {
    val old = checkNotNull(frames.attach(a, 0, firstChange = true))
    assertTrue(frames.detach(a))
    assertNull(frames.consume(old))
    val current = checkNotNull(frames.attach(a, 0, firstChange = true))
    assertSame(a, frames.consume(current))
  }
}
