import Foundation
import WebKit

/// Raises the software keyboard for the composer the page focuses after a
/// **Cite** tap.
///
/// The page answers `station:native-cite` by putting the caret after the new
/// citation marker, after a lazy import and an animation frame. WebKit starts
/// an input session (shows the keyboard) for a programmatic focus only while
/// the person is interacting with the page, and a tap on the native edit menu
/// is not page interaction, so the field is focused with no keyboard.
///
/// WKWebView has no public switch for this. WebKit asks its input delegate
/// (`_inputDelegate`, the `_WKInputDelegate` SPI) to decide each focus through
/// `_webView:decidePolicyForFocusedElement:`: `Auto` keeps WebKit's own rule,
/// `Allow` starts the session. This delegate answers `Allow` once, for the
/// first focus within `window` seconds of a Cite tap while the webview is on
/// the app origin, and `Auto` otherwise, so every other focus behaves as
/// before. If the SPI is missing, or something else already owns the input
/// delegate, nothing is installed and Cite still focuses the composer, only
/// without the keyboard.
///
/// Main thread only.
final class CiteKeyboard: NSObject {
  /// `_WKFocusStartsInputSessionPolicy`.
  enum Policy: Int {
    case auto = 0
    case allow = 1
  }

  /// Covers the page's lazy import and animation frame before it focuses the
  /// composer. Mirrors `SelectionCite.KEYBOARD_WINDOW_MS` on Android.
  static let window: TimeInterval = 2

  private static let setter = NSSelectorFromString("_setInputDelegate:")
  private static let getter = NSSelectorFromString("_inputDelegate")
  /// WebKit holds its input delegate weakly.
  private static var delegates: [ObjectIdentifier: CiteKeyboard] = [:]

  /// Until when (`ProcessInfo.systemUptime`) the next focus may start an input session.
  private var allowUntil: TimeInterval?

  /// The policy for a focus at `now`; consumes an open window.
  func decide(now: TimeInterval, appOrigin: Bool) -> Policy {
    guard let until = allowUntil else { return .auto }
    allowUntil = nil
    return now <= until && appOrigin ? .allow : .auto
  }

  func arm(now: TimeInterval) { allowUntil = now + CiteKeyboard.window }

  @objc(_webView:decidePolicyForFocusedElement:)
  func webView(_ webView: WKWebView, decidePolicyForFocusedElement info: AnyObject) -> Int {
    decide(now: ProcessInfo.processInfo.systemUptime, appOrigin: SelectionCite.appOrigin(webView.url)).rawValue
  }

  static func install(on view: WKWebView) {
    let key = ObjectIdentifier(view)
    guard delegates[key] == nil, view.responds(to: setter), view.responds(to: getter) else { return }
    if view.perform(getter)?.takeUnretainedValue() != nil { return }
    let delegate = CiteKeyboard()
    delegates[key] = delegate
    view.perform(setter, with: delegate)
  }

  /// A Cite tap: the next focus within `window` raises the keyboard.
  static func armed(_ view: WKWebView) {
    delegates[ObjectIdentifier(view)]?.arm(now: ProcessInfo.processInfo.systemUptime)
  }
}
