package io.kontourai.station.mediaintake

import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.webkit.WebView
import java.util.WeakHashMap

/**
 * The fixed **Cite** item in Chromium's floating text-selection toolbar.
 *
 * The page decides what is citable and reports it through the plugin's
 * `set_cite_available` command (`src-ui/src/platform/native/cite-menu.ts`);
 * this object only offers the item while that report is true, the view is on
 * the app origin and the selection is read-only. A tap dispatches [EVENT] on
 * the page's `window` and finishes the action mode only after the page's
 * listeners have run: Chromium clears the DOM selection when its action mode
 * is destroyed, and the page reads `window.getSelection()` in its listener.
 *
 * Kept apart from [KeyboardImageIntake]'s image paste (a different feature
 * with its own state) and composed with it in [KeyboardImageIntake.actionMode],
 * the one entry Wry's generated `startActionMode` override calls.
 *
 * Every member runs on the main thread.
 */
object SelectionCite {
  internal const val EVENT = "station:native-cite"
  internal const val TITLE = "Cite"

  private val available = WeakHashMap<WebView, Boolean>()
  private val openModes = WeakHashMap<WebView, MutableSet<ActionMode>>()

  internal fun isAvailable(view: WebView): Boolean =
    available[view] == true && KeyboardImageIntake.appOrigin(view.url)

  /** The page's report; an open toolbar is rebuilt when it changes. */
  fun setAvailable(view: WebView, value: Boolean) {
    val changed = (available[view] == true) != value
    if (value) available[view] = true else available.remove(view)
    if (changed) openModes[view]?.toList()?.forEach { it.invalidate() }
  }

  /** A detached or replaced view forgets its report; a new page must report again. */
  fun reset(view: WebView) {
    available.remove(view)
    openModes.remove(view)
  }

  // Chromium uses framework ids; older providers expose these resource names.
  // Never identify an action by translated display text.
  private fun isAction(view: WebView, item: MenuItem, id: Int, legacyName: String): Boolean {
    if (item.itemId == id) return true
    return try {
      view.context.resources.getResourceEntryName(item.itemId) == legacyName
    } catch (_: android.content.res.Resources.NotFoundException) { false }
  }

  /**
   * A selection Chromium offers to copy but not to cut or paste is read-only
   * text. The page already reports false inside the composer; this keeps an
   * editable field, or a caret with no selection, from ever showing Cite.
   */
  internal fun readOnlySelection(view: WebView, menu: Menu, own: MenuItem?): Boolean {
    var copy = false
    for (index in 0 until menu.size()) {
      val item = menu.getItem(index)
      if (item === own) continue
      if (isAction(view, item, android.R.id.cut, "select_action_menu_cut") ||
          isAction(view, item, android.R.id.paste, "select_action_menu_paste") ||
          isAction(view, item, android.R.id.pasteAsPlainText, "select_action_menu_paste_as_plain_text")) return false
      if (isAction(view, item, android.R.id.copy, "select_action_menu_copy")) copy = true
    }
    return copy
  }

  @JvmStatic
  fun actionMode(view: WebView, original: ActionMode.Callback): ActionMode.Callback =
    object : ActionMode.Callback2() {
      private val citeId = android.view.View.generateViewId()
      private var citeItem: MenuItem? = null
      private var open: ActionMode? = null

      /** True when the menu changed. Trusts the saved item only while it is still in this menu. */
      private fun sync(menu: Menu): Boolean {
        val present = citeItem?.let { menu.findItem(citeId) === it } == true
        val wanted = isAvailable(view) && readOnlySelection(view, menu, citeItem)
        if (wanted == present) return false
        if (present) menu.removeItem(citeId)
        citeItem = if (wanted) {
          // Order 0 sorts ahead of Chromium's own items, so Cite leads the toolbar.
          menu.add(Menu.NONE, citeId, 0, TITLE).apply { setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS) }
        } else null
        return true
      }

      override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
        val created = original.onCreateActionMode(mode, menu)
        if (created) {
          open = mode
          openModes.getOrPut(view) { mutableSetOf() }.add(mode)
          sync(menu)
        }
        return created
      }

      override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
        val prepared = original.onPrepareActionMode(mode, menu)
        return sync(menu) || prepared
      }

      override fun onDestroyActionMode(mode: ActionMode) {
        openModes[view]?.remove(mode)
        open = null
        original.onDestroyActionMode(mode)
      }

      override fun onGetContentRect(mode: ActionMode, target: android.view.View, rect: android.graphics.Rect) {
        if (original is ActionMode.Callback2) original.onGetContentRect(mode, target, rect)
        else super.onGetContentRect(mode, target, rect)
      }

      override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
        if (item.itemId != citeId) return original.onActionItemClicked(mode, item)
        // A stale tap after the page withdrew availability, or after navigation, does nothing.
        if (!isAvailable(view)) { mode.invalidate(); return true }
        view.evaluateJavascript(appScript("window.dispatchEvent(new CustomEvent('$EVENT'))")) {
          if (open === mode) mode.finish()
        }
        return true
      }
    }
}
