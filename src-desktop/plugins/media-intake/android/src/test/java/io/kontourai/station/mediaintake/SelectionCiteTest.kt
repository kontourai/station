package io.kontourai.station.mediaintake

import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.webkit.ValueCallback
import android.webkit.WebView
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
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

  /** Stands in for Chromium's callback: fills the menu with the given framework actions. */
  private class Chromium(private val actions: List<Int>) : ActionMode.Callback {
    val clicked = mutableListOf<Int>()
    var destroyed = false
    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
      actions.forEachIndexed { index, id -> menu.add(Menu.NONE, id, index + 1, "action $id") }
      return true
    }
    override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false
    override fun onDestroyActionMode(mode: ActionMode) { destroyed = true }
    override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean { clicked += item.itemId; return true }
  }

  private val views = mutableListOf<PageView>()

  private fun pageView(): PageView {
    val activity = Robolectric.buildActivity(android.app.Activity::class.java).setup().get()
    return PageView(activity).also { activity.setContentView(it); views += it }
  }

  private fun menuFor(view: WebView): Menu = android.widget.PopupMenu(view.context, view).menu

  private fun Menu.titles() = (0 until size()).map { getItem(it).title.toString() }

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
}
