package com.preeternal.reactnativegodot

// UI thread only. Ownership follows the requested surface, even while Godot
// still holds the previous surface after a failed detach.
internal class NamedWindowOwners<T : Any> {
  private val owners = mutableMapOf<String, T>()

  fun owns(name: String, view: T): Boolean = owners[name] === view

  fun attach(name: String, view: T, firstChange: Boolean): Boolean {
    if (!firstChange) return owns(name, view)
    owners[name] = view
    return true
  }

  fun detach(name: String, view: T): Boolean {
    if (!owns(name, view)) return false
    owners.remove(name)
    return true
  }
}
