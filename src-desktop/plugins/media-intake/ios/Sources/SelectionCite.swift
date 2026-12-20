import ObjectiveC
import UIKit
import WebKit

/// The fixed **Cite** item in WKWebView's text-selection edit menu.
///
/// Since iOS 16 the edit menu is assembled through `UIMenuBuilder`
/// (`UIMenuSystem.context`) along the responder chain, so the item is added in
/// `buildMenu(with:)` of the Tauri webview's own class (Wry's `WKWebView`
/// subclass); no other view or class is touched. The page decides what is
/// citable and reports it through `set_cite_available`
/// (`src-ui/src/platform/native/cite-menu.ts`). The item appears only while
/// that report is true, the webview is on the app origin and the selection is
/// read-only. A tap dispatches `station:native-cite` on the page's `window`;
/// WebKit keeps the selection when the menu closes, so the page can read it.
///
/// Main thread only.
enum SelectionCite {
  static let event = "station:native-cite"
  static let title = "Cite"
  static let identifier = UIAction.Identifier("io.kontourai.station.cite")

  private static weak var webview: WKWebView?
  private static var available = false
  private static var patched = Set<ObjectIdentifier>()

  /// The bundled app origin on iOS (Wry's `tauri://localhost`).
  static func appOrigin(_ url: URL?) -> Bool {
    url?.scheme == "tauri" && url?.host == "localhost" && url?.port == nil
  }

  /// Recheck in the JS world too: navigation can race the native URL.
  static func appScript(_ script: String) -> String {
    "if (location.origin === 'tauri://localhost') { \(script) }"
  }

  static func install(on view: WKWebView) {
    webview = view
    guard let cls = object_getClass(view) else { return }
    guard patched.insert(ObjectIdentifier(cls)).inserted else { return }
    let selector = #selector(UIResponder.buildMenu(with:))
    guard let inherited = class_getInstanceMethod(cls, selector) else { return }
    typealias BuildMenu = @convention(c) (AnyObject, Selector, UIMenuBuilder) -> Void
    let previous = unsafeBitCast(method_getImplementation(inherited), to: BuildMenu.self)
    let block: @convention(block) (AnyObject, UIMenuBuilder) -> Void = { receiver, builder in
      previous(receiver, selector, builder)
      if let view = receiver as? WKWebView { contribute(to: builder, in: view) }
    }
    let replacement = imp_implementationWithBlock(block)
    // Add an override on this class; replace only an implementation it owns.
    if !class_addMethod(cls, selector, replacement, method_getTypeEncoding(inherited)) {
      method_setImplementation(inherited, replacement)
    }
  }

  static func setAvailable(_ value: Bool) {
    guard available != value else { return }
    available = value
    // An open menu was built before this report; let UIKit rebuild it.
    if #available(iOS 16, *), let view = webview {
      visibleEditMenus(in: view).forEach { $0.reloadVisibleMenu() }
    }
  }

  @available(iOS 16, *)
  private static func visibleEditMenus(in view: UIView) -> [UIEditMenuInteraction] {
    view.interactions.compactMap { $0 as? UIEditMenuInteraction }
      + view.subviews.flatMap(visibleEditMenus(in:))
  }

  private static func firstResponder(in view: UIView) -> UIView? {
    if view.isFirstResponder { return view }
    for child in view.subviews { if let found = firstResponder(in: child) { return found } }
    return nil
  }

  /// WebKit offers Copy for any range selection and Cut or Paste only where
  /// the selection is editable. The page reports false inside the composer;
  /// this keeps an editable field, or a bare caret, from ever showing Cite.
  static func readOnlySelection(in view: WKWebView) -> Bool {
    guard let responder = firstResponder(in: view) else { return false }
    return responder.canPerformAction(#selector(UIResponderStandardEditActions.copy(_:)), withSender: nil)
      && !responder.canPerformAction(#selector(UIResponderStandardEditActions.cut(_:)), withSender: nil)
      && !responder.canPerformAction(#selector(UIResponderStandardEditActions.paste(_:)), withSender: nil)
  }

  static func contribute(to builder: UIMenuBuilder, in view: WKWebView) {
    guard builder.system == .context, view === webview, available, appOrigin(view.url),
      readOnlySelection(in: view)
    else { return }
    let cite = UIAction(title: title, identifier: identifier) { [weak view] _ in
      guard let view, available, appOrigin(view.url) else { return }
      view.evaluateJavaScript(appScript("window.dispatchEvent(new CustomEvent('\(event)'))"))
    }
    // First in the menu, ahead of Copy.
    let lead = UIMenu(title: "", options: .displayInline, children: [cite])
    if let root = builder.menu(for: .root) {
      builder.replace(menu: .root, with: root.replacingChildren([lead] + root.children))
    }
  }
}
