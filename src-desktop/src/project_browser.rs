//! A human-only site window. Never import the shared browser's session, a
//! navigation path, a Station credential, or a renderer-selected profile ID.
use serde::Deserialize;
use tauri::Manager;
use url::Url;

#[derive(Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Action {
    Open,
    Forget,
    Close,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    action: Action,
    station: String,
    project_id: String,
    principal_key: String,
    origin: String,
}

fn site(request: &Request) -> Result<(Url, [u8; 16]), String> {
    let url = Url::parse(&request.origin).map_err(|_| "Invalid site")?;
    let domain = url.domain().ok_or("Expected a domain")?;
    if url.scheme() != "https"
        || url.origin().ascii_serialization() != request.origin
        || !domain.contains('.')
        || domain.ends_with('.')
        || ["localhost", "local", "internal", "home.arpa"]
            .iter()
            .any(|name| domain == *name || domain.ends_with(&format!(".{name}")))
        || [
            &request.station,
            &request.project_id,
            &request.principal_key,
        ]
        .iter()
        .any(|field| field.trim().is_empty() || field.len() > 4096)
    {
        return Err("Invalid Project site".into());
    }
    let scope = serde_json::to_vec(&(
        "station-project-browser-v1",
        &request.station,
        &request.project_id,
        &request.principal_key,
        &request.origin,
    ))
    .unwrap();
    let hash = ring::digest::digest(&ring::digest::SHA256, &scope);
    let mut id = [0; 16];
    id.copy_from_slice(&hash.as_ref()[..16]);
    Ok((url, id))
}

#[cfg(not(mobile))]
fn accepts(site: &Url, next: &Url) -> bool {
    next.scheme() == "https"
        && next.origin() == site.origin()
        && next.username().is_empty()
        && next.password().is_none()
}

#[cfg(not(mobile))]
fn open(app: &tauri::AppHandle, label: &str, site: Url, _id: [u8; 16]) -> tauri::Result<()> {
    use tauri::{webview::NewWindowResponse, WebviewUrl};
    let title = format!("Station • {}", site.origin().ascii_serialization());
    let target = WebviewUrl::External(site.clone());
    #[cfg(not(target_os = "linux"))]
    tauri::WebviewWindowBuilder::new(app, label, target)
        .title(title)
        .profile_identifier(_id)
        .on_navigation(move |next| accepts(&site, next))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build()?;
    #[cfg(target_os = "linux")]
    {
        // A separate native window owns the temporary child. The shared
        // canvas remains mounted and keeps its stream and control lease.
        let window = tauri::window::WindowBuilder::new(app, label)
            .title(title)
            .visible(false)
            .build()?;
        let child = tauri::webview::WebviewBuilder::new(label, target)
            .incognito(true)
            .on_navigation(move |next| accepts(&site, next))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false);
        let result = (|| {
            let view = window.add_child(
                child,
                tauri::PhysicalPosition::new(0, 0),
                window.inner_size()?,
            )?;
            view.set_auto_resize(true)?;
            window.show()
        })();
        if result.is_err() {
            let _ = window.destroy();
        }
        result?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn station_project_browser(
    webview: tauri::Webview,
    request: Request,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Only the main Station window can manage Project sites".into());
    }
    let (site, id) = site(&request)?;
    let app = webview.app_handle();
    let profile = uuid::Uuid::from_bytes(id);
    #[cfg(target_os = "ios")]
    {
        let action = match request.action {
            Action::Open => "open",
            Action::Forget => "forget",
            Action::Close => "close",
        };
        tauri_plugin_station_project_browser::manage_site(
            app,
            action,
            site.as_str(),
            &profile.to_string(),
        )
        .await
    }
    #[cfg(not(mobile))]
    {
        // Older runtimes silently use the default store.
        #[cfg(target_os = "macos")]
        if !objc2::available!(macos = 14.0) {
            return Err("Requires macOS 14".into());
        }
        #[cfg(target_os = "windows")]
        if !tauri::webview_version()
            .ok()
            .and_then(|v| v.split('.').next()?.parse::<u32>().ok())
            .is_some_and(|v| v >= 101)
        {
            return Err("Requires WebView2 101 or later".into());
        }
        let label = format!("browser-preview-project-{profile}");
        if let Some(window) = app.get_webview_window(&label) {
            return match request.action {
                Action::Open => window.set_focus().map_err(|e| e.to_string()),
                Action::Close => window.destroy().map_err(|e| e.to_string()),
                Action::Forget => Err("Close the site before clearing its data".into()),
            };
        }
        match request.action {
            Action::Open => open(app, &label, site, id).map_err(|e| e.to_string()),
            Action::Close => Ok(()),
            #[cfg(target_os = "linux")]
            Action::Forget => Err("Linux sites are temporary".into()),
            #[cfg(not(target_os = "linux"))]
            Action::Forget => app.remove_profile(id).await.map_err(|e| e.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Request {
        Request {
            action: Action::Open,
            station: "one".into(),
            project_id: "project".into(),
            principal_key: "account".into(),
            origin: "https://example.org".into(),
        }
    }
    #[test]
    fn profile_is_bound_to_each_dimension_and_stable_for_removal() {
        let (_, id) = site(&request()).unwrap();
        assert_eq!(
            site(&Request {
                action: Action::Forget,
                ..request()
            })
            .unwrap()
            .1,
            id
        );
        for other in [
            Request {
                station: "two".into(),
                ..request()
            },
            Request {
                project_id: "second".into(),
                ..request()
            },
            Request {
                principal_key: "other".into(),
                ..request()
            },
            Request {
                origin: "https://other.org".into(),
                ..request()
            },
        ] {
            assert_ne!(site(&other).unwrap().1, id);
        }
    }
    #[test]
    fn accepts_only_canonical_https_origins() {
        for origin in [
            "http://example.org",
            "https://user@example.org",
            "https://example.org/path",
            "https://example.org?token=1",
            "https://example.org#secret",
            "https://localhost",
            "https://tauri.localhost",
            "https://127.0.0.1",
            "https://[::1]",
            "https://printer.local",
            "https://intranet",
            "tauri://localhost",
        ] {
            assert!(
                site(&Request {
                    origin: origin.into(),
                    ..request()
                })
                .is_err(),
                "{origin}"
            );
        }
        assert!(site(&Request {
            station: String::new(),
            ..request()
        })
        .is_err());
    }
    #[cfg(not(mobile))]
    #[test]
    fn navigation_stays_on_site_even_for_redirects() {
        let (url, _) = site(&request()).unwrap();
        assert!(accepts(&url, &url.join("/news").unwrap()));
        for next in [
            "https://example.org:444",
            "https://a.example.org",
            "https://example.org.evil.test",
            "https://user@example.org",
            "http://example.org",
            "blob:https://example.org/a",
            "file:///tmp",
        ] {
            assert!(!accepts(&url, &Url::parse(next).unwrap()), "{next}");
        }
    }
}
