package io.kontourai.station.mediaintake

import android.os.SystemClock
import android.text.InputType
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.WebView
import java.util.WeakHashMap

/**
 * The **Cite** item in Chromium's floating text-selection toolbar.
 *
 * The page decides what is citable, and what the item says, and reports both
 * through the plugin's `set_cite_available` command
 * (`src-ui/src/platform/native/cite-menu.ts`); this object only offers the
 * item while that report is true, the view is on the app origin and the
 * selection is read-only. The page's label is used when it is a single
 * non-empty line of at most [LABEL_MAX] code points, otherwise [TITLE].
 * A tap dispatches [EVENT] on the page's `window` and finishes the action
 * mode only after the page's listeners have run: Chromium clears the DOM
 * selection when its action mode is destroyed, and the page reads
 * `window.getSelection()` in its listener.
 *
 * Cite leads the toolbar. The framework's floating toolbar always sorts the
 * item with id `android.R.id.textAssist` (the text classifier's smart action,
 * such as Translate) first, whatever its order, so while Cite is shown that
 * item is stood in for by a copy under another id, placed right after Cite. A
 * tap on the stand-in is handed to Chromium as the original item. When Cite
 * goes away the smart action is put back as it was.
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
  /** Mirrors `NATIVE_CITE_LABEL_MAX` in `cite-menu.ts`. */
  internal const val LABEL_MAX = 40

  private val available = WeakHashMap<WebView, Boolean>()
  private val labels = WeakHashMap<WebView, String>()
  private val openModes = WeakHashMap<WebView, MutableSet<ActionMode>>()
  /** Until when (uptime ms) the page's next editable focus raises the keyboard, after a Cite tap. */
  private val raiseKeyboardUntil = WeakHashMap<WebView, Long>()
  /** Covers the page's lazy import and animation frame before it focuses the composer. */
  internal const val KEYBOARD_WINDOW_MS = 2_000L

  internal fun isAvailable(view: WebView): Boolean =
    available[view] == true && KeyboardImageIntake.appOrigin(view.url)

  /** The page's label when it is one non-empty line of at most [LABEL_MAX] code points; [TITLE] otherwise. */
  internal fun label(raw: String?): String {
    val text = raw?.trim() ?: return TITLE
    if (text.isEmpty() || text.codePointCount(0, text.length) > LABEL_MAX) return TITLE
    if (text.any { Character.isISOControl(it) || it == '\u2028' || it == '\u2029' }) return TITLE
    return text
  }

  internal fun title(view: WebView): String = labels[view] ?: TITLE

  /** The page's report; an open toolbar is rebuilt when availability or the label changes. */
  fun setAvailable(view: WebView, value: Boolean, label: String? = null) {
    val title = label(label)
    val changed = (available[view] == true) != value || title(view) != title
    if (value) available[view] = true else available.remove(view)
    if (title == TITLE) labels.remove(view) else labels[view] = title
    if (changed) openModes[view]?.toList()?.forEach { it.invalidate() }
  }

  /** A detached or replaced view forgets its report; a new page must report again. */
  fun reset(view: WebView) {
    available.remove(view)
    labels.remove(view)
    openModes.remove(view)
    raiseKeyboardUntil.remove(view)
  }

  /**
   * Called for every input connection the view opens. The first editable
   * field the page focuses within [KEYBOARD_WINDOW_MS] of a Cite tap gets the
   * soft keyboard: the page puts the caret after the new anchor, but Chromium
   * raises the keyboard only for a focus that follows a touch on the page,
   * and a native menu tap is not one.
   */
  internal fun inputOpened(view: WebView, info: EditorInfo) {
    val until = raiseKeyboardUntil[view] ?: return
    if (SystemClock.uptimeMillis() > until) { raiseKeyboardUntil.remove(view); return }
    if (info.inputType and InputType.TYPE_MASK_CLASS == InputType.TYPE_NULL) return
    raiseKeyboardUntil.remove(view)
    // Once the connection is open, so the keyboard binds to the field just focused.
    view.post {
      if (KeyboardImageIntake.appOrigin(view.url)) {
        view.context.getSystemService(InputMethodManager::class.java)?.showSoftInput(view, 0)
      }
    }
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

  private fun indexOf(menu: Menu, item: MenuItem): Int =
    (0 until menu.size()).firstOrNull { menu.getItem(it) === item } ?: -1

  /** A copy of [from] under [id]; Chromium reads only the id, group and intent of a clicked item. */
  private fun copyItem(menu: Menu, from: MenuItem, id: Int): MenuItem =
    menu.add(from.groupId, id, from.order, from.title).apply {
      titleCondensed = from.titleCondensed
      icon = from.icon
      intent = from.intent
      isEnabled = from.isEnabled
      isVisible = from.isVisible
      if (android.os.Build.VERSION.SDK_INT >= 26) {
        contentDescription = from.contentDescription
        tooltipText = from.tooltipText
      }
      setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS or MenuItem.SHOW_AS_ACTION_WITH_TEXT)
    }

  @JvmStatic
  fun actionMode(view: WebView, original: ActionMode.Callback): ActionMode.Callback =
    object : ActionMode.Callback2() {
      private val citeId = android.view.View.generateViewId()
      private val standInId = android.view.View.generateViewId()
      private var citeItem: MenuItem? = null
      /** Chromium's smart action, removed from the menu while [standIn] shows it after Cite. */
      private var smartAction: MenuItem? = null
      private var standIn: MenuItem? = null
      private var open: ActionMode? = null

      /** True when the menu changed. Trusts a saved item only while it is still in this menu. */
      private fun sync(menu: Menu): Boolean {
        val present = citeItem?.let { menu.findItem(citeId) === it } == true
        val wanted = isAvailable(view) && readOnlySelection(view, menu, citeItem)
        var changed = false
        if (present && !wanted) {
          menu.removeItem(citeId)
          citeItem = null
          changed = true
        } else if (wanted && !present) {
          citeItem = menu.add(Menu.NONE, citeId, 0, title(view)).apply { setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS) }
          changed = true
        } else if (wanted) {
          val cite = citeItem!!
          if (cite.title.toString() != title(view)) { cite.title = title(view); changed = true }
        }
        return arrangeSmartAction(menu, wanted) || changed
      }

      /** Keeps Chromium's smart action after Cite while Cite is shown, and as it was otherwise. */
      private fun arrangeSmartAction(menu: Menu, citeLeads: Boolean): Boolean {
        val shown = standIn?.takeIf { menu.findItem(standInId) === it }
        if (shown == null) standIn = null // Chromium rebuilt its menu items
        val raw = menu.findItem(android.R.id.textAssist)
        if (!citeLeads) {
          if (shown == null) { smartAction = null; return false }
          menu.removeItem(standInId)
          standIn = null
          // Put the original back unless Chromium already added its own again.
          if (raw == null) smartAction?.let { copyItem(menu, it, android.R.id.textAssist) }
          smartAction = null
          return true
        }
        val cite = citeItem ?: return false
        if (raw != null) {
          if (shown != null) menu.removeItem(standInId)
          menu.removeItem(android.R.id.textAssist)
          smartAction = raw
          standIn = copyItem(menu, raw, standInId)
          return true
        }
        // Equal orders keep insertion order, so a stand-in added before Cite moves behind it.
        if (shown != null && indexOf(menu, shown) < indexOf(menu, cite)) {
          menu.removeItem(standInId)
          standIn = copyItem(menu, smartAction ?: shown, standInId)
          return true
        }
        return false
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
        smartAction = null
        standIn = null
        original.onDestroyActionMode(mode)
      }

      override fun onGetContentRect(mode: ActionMode, target: android.view.View, rect: android.graphics.Rect) {
        if (original is ActionMode.Callback2) original.onGetContentRect(mode, target, rect)
        else super.onGetContentRect(mode, target, rect)
      }

      override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
        if (item.itemId == standInId) {
          // Chromium acts on its own item: the stand-in carries the same group and intent.
          return original.onActionItemClicked(mode, smartAction ?: return true)
        }
        if (item.itemId != citeId) return original.onActionItemClicked(mode, item)
        // A stale tap after the page withdrew availability, or after navigation, does nothing.
        if (!isAvailable(view)) { mode.invalidate(); return true }
        view.evaluateJavascript(appScript("window.dispatchEvent(new CustomEvent('$EVENT'))")) {
          if (open === mode) mode.finish()
        }
        raiseKeyboardUntil[view] = SystemClock.uptimeMillis() + KEYBOARD_WINDOW_MS
        return true
      }
    }
}
