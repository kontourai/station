package io.kontourai.station.mediaintake

import android.os.Looper
import android.text.InputType
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.ValueCallback
import android.webkit.WebView
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], manifest = Config.NONE)
class SelectionCiteTest {
  /** Records scripts; the page's reply is delivered only when the test says so. */
  private class PageView(activity: android.app.Activity) : WebView(activity) {
    val scripts = mutableListOf<String>()
    val replies = mutableListOf<ValueCallback<String>?>()
    var pageUrl: String? = "http://tauri.localhost/"
    override fun getUrl(): String? = pageUrl
    override fun evaluateJavascript(script: String, callback: ValueCallback<String>?) {
      scripts += script
      replies += callback
    }
  }

  private class Mode(private val menu: Menu) : ActionMode() {
    var invalidated = 0
    var finished = 0
    override fun setTitle(title: CharSequence?) {}
    override fun setTitle(resId: Int) {}
    override fun setSubtitle(title: CharSequence?) {}
    override fun setSubtitle(resId: Int) {}
    override fun setCustomView(view: android.view.View?) {}
    override fun invalidate() { invalidated++ }
    override fun finish() { finished++ }
    override fun getMenu() = menu
    override fun getTitle(): CharSequence = ""
    override fun getSubtitle(): CharSequence = ""
    override fun getCustomView(): android.view.View? = null
    override fun getMenuInflater() = android.view.MenuInflater(null)
  }

  /**
   * Stands in for Chromium's callback: fills the menu with the given framework
   * actions and, once [classified], the text classifier's smart action, which
   * Chromium adds at order 0 under `android.R.id.textAssist` in its own group.
   * With [rebuild], every prepare removes its groups and adds them again, as
   * Chromium does when a classification arrives.
   */
  private class Chromium(
    private val actions: List<Int>,
    var classified: Boolean = false,
    private val rebuild: Boolean = false,
  ) : ActionMode.Callback {
    val clicked = mutableListOf<Int>()
    val clickedItems = mutableListOf<MenuItem>()
    var destroyed = false
    val smartIntent = android.content.Intent("android.intent.action.TRANSLATE").putExtra("text", "selected")
    val smartIcon = android.graphics.drawable.ColorDrawable(0xff336699.toInt())

    private fun fill(menu: Menu) {
      if (classified) {
        menu.add(SMART_GROUP, android.R.id.textAssist, 0, "Translate").apply {
          icon = smartIcon
          intent = smartIntent
          setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS or MenuItem.SHOW_AS_ACTION_WITH_TEXT)
        }
      }
      actions.forEachIndexed { index, id -> menu.add(DEFAULT_GROUP, id, index + 1, "action $id") }
    }
    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean { fill(menu); return true }
    override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
      if (!rebuild) return false
      menu.removeGroup(SMART_GROUP)
      menu.removeGroup(DEFAULT_GROUP)
      fill(menu)
      return true
    }
    override fun onDestroyActionMode(mode: ActionMode) { destroyed = true }
    override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
      clicked += item.itemId
      clickedItems += item
      return true
    }

    companion object {
      const val SMART_GROUP = 0x7f0a0001
      const val DEFAULT_GROUP = 0x7f0a0002
    }
  }

  private val views = mutableListOf<PageView>()

  private fun pageView(): PageView {
    val activity = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    return PageView(activity).also { activity.setContentView(it); views += it }
  }

  private fun menuFor(view: WebView): Menu = android.widget.PopupMenu(view.context, view).menu

  private fun Menu.titles() = (0 until size()).map { getItem(it).title.toString() }
  private fun Menu.ids() = (0 until size()).map { getItem(it).itemId }

  @After fun forgetViews() { views.forEach(SelectionCite::reset) }

  @Test fun citeLeadsTheReadOnlySelectionToolbarOnlyWhileThePageSaysSo() {
    val view = pageView()
    val menu = menuFor(view)
    val mode = Mode(menu)
    val chromium = Chromium(listOf(android.R.id.copy, android.R.id.shareText, android.R.id.selectAll))
    val callback = KeyboardImageIntake.actionMode(view, chromium) // the generated override's entry

    assertTrue(callback.onCreateActionMode(mode, menu))
    assertFalse("hidden before the page reports", menu.titles().contains("Cite"))

    SelectionCite.setAvailable(view, true)
    assertEquals("an open toolbar is rebuilt when availability changes", 1, mode.invalidated)
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertEquals(SelectionCite.TITLE, menu.getItem(0).title.toString())
    assertEquals(4, menu.size())
    assertFalse("a second prepare changes nothing", callback.onPrepareActionMode(mode, menu))

    SelectionCite.setAvailable(view, true)
    assertEquals("an unchanged report does not rebuild", 1, mode.invalidated)

    menu.clear() // a provider that rebuilds its menu must not lose Cite for good
    chromium.onCreateActionMode(mode, menu)
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertEquals(SelectionCite.TITLE, menu.getItem(0).title.toString())

    SelectionCite.setAvailable(view, false)
    assertEquals(2, mode.invalidated)
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertFalse(menu.titles().contains("Cite"))
    assertEquals(3, menu.size())

    callback.onDestroyActionMode(mode)
    assertTrue(chromium.destroyed)
    SelectionCite.setAvailable(view, true)
    assertEquals("a destroyed toolbar is not touched again", 2, mode.invalidated)
  }

  @Test fun editableFieldsAndBareCaretsNeverOfferCite() {
    val view = pageView()
    SelectionCite.setAvailable(view, true)
    val editableMenus = listOf(
      listOf(android.R.id.cut, android.R.id.copy, android.R.id.selectAll),
      listOf(android.R.id.copy, android.R.id.paste),
      listOf(android.R.id.copy, android.R.id.pasteAsPlainText),
      listOf(android.R.id.paste, android.R.id.selectAll), // a caret in the composer
      listOf(android.R.id.selectAll), // nothing selected to copy
    )
    for (actions in editableMenus) {
      val menu = menuFor(view)
      val mode = Mode(menu)
      val callback = SelectionCite.actionMode(view, Chromium(actions))
      assertTrue(callback.onCreateActionMode(mode, menu))
      callback.onPrepareActionMode(mode, menu)
      assertFalse("Cite offered for $actions", menu.titles().contains("Cite"))
      callback.onDestroyActionMode(mode)
    }
  }

  @Test fun tappingCiteDispatchesToThePageAndClosesTheToolbarOnlyAfterItsListenersRan() {
    val view = pageView()
    SelectionCite.setAvailable(view, true)
    val menu = menuFor(view)
    val mode = Mode(menu)
    val chromium = Chromium(listOf(android.R.id.copy))
    val callback = SelectionCite.actionMode(view, chromium)
    callback.onCreateActionMode(mode, menu)
    val cite = menu.getItem(0)
    assertEquals(SelectionCite.TITLE, cite.title.toString())

    assertTrue(callback.onActionItemClicked(mode, cite))
    assertEquals(
      listOf("if (location.origin === 'http://tauri.localhost') { window.dispatchEvent(new CustomEvent('station:native-cite')) }"),
      view.scripts,
    )
    assertTrue("Chromium never sees the Cite tap", chromium.clicked.isEmpty())
    assertEquals("Chromium clears the selection on finish, so wait for the page", 0, mode.finished)
    view.replies.single()!!.onReceiveValue("null")
    assertEquals(1, mode.finished)

    assertTrue(callback.onActionItemClicked(mode, menu.findItem(android.R.id.copy)))
    assertEquals(listOf(android.R.id.copy), chromium.clicked)
  }

  @Test fun aStaleTapAfterThePageWithdrewDispatchesNothing() {
    val view = pageView()
    SelectionCite.setAvailable(view, true)
    val menu = menuFor(view)
    val mode = Mode(menu)
    val callback = SelectionCite.actionMode(view, Chromium(listOf(android.R.id.copy)))
    callback.onCreateActionMode(mode, menu)
    val cite = menu.getItem(0)
    SelectionCite.setAvailable(view, false)
    assertTrue(callback.onActionItemClicked(mode, cite))
    assertTrue(view.scripts.isEmpty())
    assertEquals(0, mode.finished)
  }

  @Test fun foreignOriginsNeverSeeOrReceiveCite() {
    val view = pageView()
    SelectionCite.setAvailable(view, true)
    val menu = menuFor(view)
    val mode = Mode(menu)
    val callback = SelectionCite.actionMode(view, Chromium(listOf(android.R.id.copy)))
    callback.onCreateActionMode(mode, menu)
    val cite = menu.getItem(0)
    assertEquals(SelectionCite.TITLE, cite.title.toString())

    view.pageUrl = "http://tauri.localhost.attacker/"
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertFalse(menu.titles().contains("Cite"))
    assertTrue(callback.onActionItemClicked(mode, cite))
    assertTrue("a navigated page is never told to cite", view.scripts.isEmpty())
  }

  @Test fun aDetachedViewForgetsThePagesReport() {
    val view = pageView()
    SelectionCite.setAvailable(view, true)
    assertTrue(SelectionCite.isAvailable(view))
    KeyboardImageIntake.detached(view) // the generated override's lifecycle seam
    assertFalse(SelectionCite.isAvailable(view))
  }

  @Test fun citeLeadsAheadOfTheSmartActionWhichStillWorksAndReturnsWhenCiteGoes() {
    val view = pageView()
    val menu = menuFor(view)
    val mode = Mode(menu)
    val chromium = Chromium(listOf(android.R.id.copy, android.R.id.shareText), classified = true)
    val callback = KeyboardImageIntake.actionMode(view, chromium)
    callback.onCreateActionMode(mode, menu)
    assertEquals("Chromium's own order before the page reports", "Translate", menu.getItem(0).title.toString())
    val original = menu.findItem(android.R.id.textAssist)

    SelectionCite.setAvailable(view, true, "Cite")
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertEquals(listOf("Cite", "Translate", "action ${android.R.id.copy}", "action ${android.R.id.shareText}"), menu.titles())
    // The floating toolbar sorts a textAssist item ahead of everything; none is left to outrank Cite.
    assertNull(menu.findItem(android.R.id.textAssist))
    val standIn = menu.getItem(1)
    assertEquals(Chromium.SMART_GROUP, standIn.groupId)
    assertEquals(0, standIn.order)
    assertSame(chromium.smartIcon, standIn.icon)
    assertSame(chromium.smartIntent, standIn.intent)
    assertTrue(standIn.isEnabled && standIn.isVisible)
    assertFalse("a second prepare changes nothing", callback.onPrepareActionMode(mode, menu))

    assertTrue(callback.onActionItemClicked(mode, standIn))
    assertEquals("Chromium acts on its own smart action", listOf(android.R.id.textAssist), chromium.clicked)
    assertSame(original, chromium.clickedItems.single())
    assertTrue("no page dispatch for the smart action", view.scripts.none { it.contains(SelectionCite.EVENT) })

    SelectionCite.setAvailable(view, false, "Cite")
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertEquals(listOf("Translate", "action ${android.R.id.copy}", "action ${android.R.id.shareText}"), menu.titles())
    val restored = menu.findItem(android.R.id.textAssist)
    assertNotNull("the smart action is back under its own id", restored)
    assertEquals(Chromium.SMART_GROUP, restored.groupId)
    assertSame(chromium.smartIntent, restored.intent)
    assertTrue(callback.onActionItemClicked(mode, restored))
    assertEquals(listOf(android.R.id.textAssist, android.R.id.textAssist), chromium.clicked)
  }

  @Test fun aLateClassificationAndChromiumsRebuildsKeepCiteFirst() {
    val view = pageView()
    SelectionCite.setAvailable(view, true, "Cite")
    val menu = menuFor(view)
    val mode = Mode(menu)
    val chromium = Chromium(listOf(android.R.id.copy, android.R.id.shareText), rebuild = true)
    val callback = SelectionCite.actionMode(view, chromium)
    callback.onCreateActionMode(mode, menu)
    assertEquals(listOf("Cite", "action ${android.R.id.copy}", "action ${android.R.id.shareText}"), menu.titles())

    chromium.classified = true // the classifier answers after the toolbar opened
    repeat(3) {
      assertTrue(callback.onPrepareActionMode(mode, menu))
      assertEquals(listOf("Cite", "Translate", "action ${android.R.id.copy}", "action ${android.R.id.shareText}"), menu.titles())
      assertFalse(menu.ids().contains(android.R.id.textAssist))
    }
    assertTrue(callback.onActionItemClicked(mode, menu.getItem(1)))
    assertEquals(listOf(android.R.id.textAssist), chromium.clicked)
    assertEquals("the item Chromium clicked is the one it added last", chromium.smartIntent, chromium.clickedItems.single().intent)

    SelectionCite.setAvailable(view, false, "Cite")
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertEquals("Chromium's re-added action is not duplicated", 1, menu.ids().count { it == android.R.id.textAssist })
    assertEquals("Translate", menu.getItem(0).title.toString())
    assertFalse(menu.titles().contains("Cite"))
  }

  @Test fun theItemShowsThePagesLabelAndFollowsItWhileOpen() {
    val view = pageView()
    val menu = menuFor(view)
    val mode = Mode(menu)
    val callback = SelectionCite.actionMode(view, Chromium(listOf(android.R.id.copy)))
    SelectionCite.setAvailable(view, true, "Citar")
    callback.onCreateActionMode(mode, menu)
    assertEquals("Citar", menu.getItem(0).title.toString())

    SelectionCite.setAvailable(view, true, "Zitieren")
    assertEquals("a new label alone rebuilds an open toolbar", 1, mode.invalidated)
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertEquals(listOf("Zitieren", "action ${android.R.id.copy}"), menu.titles())
    SelectionCite.setAvailable(view, true, "Zitieren")
    assertEquals(1, mode.invalidated)

    SelectionCite.setAvailable(view, true, null)
    assertTrue(callback.onPrepareActionMode(mode, menu))
    assertEquals("a page that sends no label gets the fallback", SelectionCite.TITLE, menu.getItem(0).title.toString())
  }

  @Test fun onlyAShortSingleLineLabelIsUsed() {
    assertEquals("Citar", SelectionCite.label("Citar"))
    assertEquals("Citar", SelectionCite.label("  Citar "))
    assertEquals("引用", SelectionCite.label("引用"))
    val longest = "x".repeat(SelectionCite.LABEL_MAX)
    assertEquals(longest, SelectionCite.label(longest))
    // 40 astral code points are 80 UTF-16 units; the bound is code points.
    val emoji = "\uD83D\uDCDD".repeat(SelectionCite.LABEL_MAX)
    assertEquals(emoji, SelectionCite.label(emoji))
    for (bad in listOf(null, "", "   ", "x".repeat(SelectionCite.LABEL_MAX + 1), "Cite\nnow", "Cite\rnow", "Cite\tnow", "Cite\u2028now", "Cite\u2029now", "Cite\u0085now", "Cite\u0000")) {
      assertEquals("label ${bad?.let { "\"$it\"" }}", SelectionCite.TITLE, SelectionCite.label(bad))
    }
  }

  private fun editable() = EditorInfo().apply { inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE }
  private fun keyboard(view: WebView) = shadowOf(view.context.getSystemService(InputMethodManager::class.java))

  /** A page view that has just had Cite tapped, with the page's reply delivered. */
  private fun citedView(): PageView {
    val view = pageView()
    SelectionCite.setAvailable(view, true)
    val menu = menuFor(view)
    val mode = Mode(menu)
    val callback = SelectionCite.actionMode(view, Chromium(listOf(android.R.id.copy)))
    callback.onCreateActionMode(mode, menu)
    assertTrue(callback.onActionItemClicked(mode, menu.getItem(0)))
    view.replies.single()!!.onReceiveValue("null")
    return view
  }

  /** The generated `onCreateInputConnection` override's entry, as Chromium opens a connection for a focused field. */
  private fun openInput(view: WebView, info: EditorInfo) {
    KeyboardImageIntake.connection(view, BaseInputConnection(view, true), info)
    shadowOf(Looper.getMainLooper()).idle()
  }

  @Test fun theFieldThePageFocusesAfterCiteGetsTheKeyboardOnce() {
    val view = citedView()
    assertFalse("nothing is raised before the page focuses a field", keyboard(view).isSoftInputVisible)
    openInput(view, EditorInfo()) // a connection for no editable field does not use up the tap
    assertFalse(keyboard(view).isSoftInputVisible)

    openInput(view, editable())
    assertTrue(keyboard(view).isSoftInputVisible)

    view.context.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(view.windowToken, 0)
    assertFalse(keyboard(view).isSoftInputVisible)
    openInput(view, editable())
    assertFalse("one Cite tap raises the keyboard once", keyboard(view).isSoftInputVisible)
  }

  @Test fun focusWithoutACiteTapOrAfterTheWindowLeavesTheKeyboardAlone() {
    val plain = pageView()
    openInput(plain, editable())
    assertFalse("only a Cite tap arms the keyboard", keyboard(plain).isSoftInputVisible)

    val late = citedView()
    shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(SelectionCite.KEYBOARD_WINDOW_MS + 1))
    openInput(late, editable())
    assertFalse("a focus long after the tap is not the cite's", keyboard(late).isSoftInputVisible)
  }

  @Test fun aStaleCiteTapOrADetachedViewArmsNothing() {
    val view = pageView()
    SelectionCite.setAvailable(view, true)
    val menu = menuFor(view)
    val callback = SelectionCite.actionMode(view, Chromium(listOf(android.R.id.copy)))
    callback.onCreateActionMode(Mode(menu), menu)
    val cite = menu.getItem(0)
    SelectionCite.setAvailable(view, false)
    callback.onActionItemClicked(Mode(menu), cite)
    openInput(view, editable())
    assertFalse("a tap that dispatched nothing raises nothing", keyboard(view).isSoftInputVisible)

    val detached = citedView()
    KeyboardImageIntake.detached(detached)
    openInput(detached, editable())
    assertFalse(keyboard(detached).isSoftInputVisible)
  }

  @Test fun aNavigatedPageNeverGetsTheKeyboard() {
    val view = citedView()
    view.pageUrl = "http://tauri.localhost.attacker/"
    openInput(view, editable())
    assertFalse(keyboard(view).isSoftInputVisible)
  }

  @Test fun aDetachedViewForgetsThePagesLabel() {
    val view = pageView()
    SelectionCite.setAvailable(view, true, "Citar")
    assertEquals("Citar", SelectionCite.title(view))
    KeyboardImageIntake.detached(view)
    assertEquals(SelectionCite.TITLE, SelectionCite.title(view))
  }
}
