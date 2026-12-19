import Foundation
import Tauri
import UIKit
import WebKit

private struct SiteRequest: Decodable {
  let action: String
  let site: URL
  let profile: UUID
}

// No Tauri configuration, user scripts or script message handlers are installed
// in this view. The navigation bar stays outside the site's drawing area.
@available(iOS 17, *)
private final class SiteView: UIViewController, WKNavigationDelegate {
  let request: SiteRequest

  init(_ request: SiteRequest) {
    self.request = request
    super.init(nibName: nil, bundle: nil)
    title = request.site.absoluteString
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      barButtonSystemItem: .close, target: self, action: #selector(close))
  }

  required init?(coder: NSCoder) { nil }

  @objc private func close() { dismiss(animated: true) }

  override func loadView() {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: request.profile)
    let browser = WKWebView(frame: .zero, configuration: configuration)
    browser.navigationDelegate = self
    view = browser
    browser.load(URLRequest(url: request.site))
  }

  private func accepts(_ url: URL?) -> Bool {
    guard let url else { return false }
    return url.scheme == "https" && url.host == request.site.host &&
      (url.port ?? 443) == (request.site.port ?? 443) && url.user == nil && url.password == nil
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let allowed = action.targetFrame != nil && !action.shouldPerformDownload && accepts(action.request.url)
    decisionHandler(allowed ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let disposition = (response.response as? HTTPURLResponse)?
      .value(forHTTPHeaderField: "Content-Disposition")?.lowercased()
    let allowed = response.canShowMIMEType && disposition?.hasPrefix("attachment") != true &&
      accepts(response.response.url)
    decisionHandler(allowed ? .allow : .cancel)
  }
}

class ProjectBrowserPlugin: Plugin {
  private weak var shell: WKWebView?
  private weak var active: UINavigationController?

  override func load(webview: WKWebView) { shell = webview }

  @objc public func manageSite(_ invoke: Invoke) throws {
    let request = try invoke.parseArgs(SiteRequest.self)
    DispatchQueue.main.async {
      guard #available(iOS 17, *) else { return invoke.reject("Requires iOS 17") }
      let current = self.active?.viewControllers.first as? SiteView
      switch request.action {
      case "close":
        if current?.request.profile == request.profile {
          self.active?.dismiss(animated: false)
        }
        invoke.resolve()
      case "forget":
        guard current?.request.profile != request.profile else {
          return invoke.reject("Close the site first")
        }
        WKWebsiteDataStore.remove(forIdentifier: request.profile) { error in
          if error != nil { invoke.reject("Could not clear site data") }
          else { invoke.resolve() }
        }
      case "open":
        guard let root = self.shell?.window?.rootViewController,
              root.presentedViewController == nil, self.active == nil else {
          return invoke.reject("Close the current view first")
        }
        let modal = UINavigationController(rootViewController: SiteView(request))
        self.active = modal
        root.present(modal, animated: true) { invoke.resolve() }
      default:
        invoke.reject("Unknown site action")
      }
    }
  }
}

@_cdecl("init_plugin_station_project_browser")
func initPlugin() -> Plugin { ProjectBrowserPlugin() }
