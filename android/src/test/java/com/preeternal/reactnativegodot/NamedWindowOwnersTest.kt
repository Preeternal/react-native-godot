package com.preeternal.reactnativegodot

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NamedWindowOwnersTest {
  private val windows = NamedWindowOwners<Any>()
  private val a = Any()
  private val b = Any()

  @Test
  fun replacementOwnsInputAndResizeBeforeNativeConfirmation() {
    assertTrue(windows.attach("sub", a, firstChange = true))
    assertTrue(windows.attach("sub", b, firstChange = true))
    assertFalse(windows.owns("sub", a))
    assertFalse(windows.attach("sub", a, firstChange = false))
    assertFalse(windows.detach("sub", a))
    assertTrue(windows.owns("sub", b))
    assertTrue(windows.attach("sub", b, firstChange = false))
  }

  @Test
  fun detachDoesNotLetAnOldResizeReclaimTheWindow() {
    windows.attach("sub", a, firstChange = true)
    windows.attach("sub", b, firstChange = true)
    assertTrue(windows.detach("sub", b))
    assertFalse(windows.owns("sub", b))
    assertFalse(windows.attach("sub", a, firstChange = false))
    assertFalse(windows.attach("sub", b, firstChange = false))
    assertTrue(windows.attach("sub", a, firstChange = true))
  }

  @Test
  fun namesAreIndependentAndViewsAreComparedByIdentity() {
    val equalA = listOf(1)
    val equalB = listOf(1)
    windows.attach("left", equalA, firstChange = true)
    windows.attach("right", equalB, firstChange = true)
    assertFalse(windows.detach("left", equalB))
    assertTrue(windows.owns("left", equalA))
    assertTrue(windows.detach("right", equalB))
    assertTrue(windows.owns("left", equalA))
  }
}
