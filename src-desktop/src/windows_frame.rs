use std::mem::size_of;
use std::ptr::{null, null_mut};
use std::sync::OnceLock;

use serde::Deserialize;
use tauri::{Emitter, EventTarget, Webview, Window};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    },
    System::LibraryLoader::GetModuleHandleW,
    UI::{
        HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi},
        Input::KeyboardAndMouse::{TrackMouseEvent, TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT},
        WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, FindWindowExW, GetClientRect, GetWindowLongPtrW,
            IsZoomed, RegisterClassW, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWLP_USERDATA,
            HTMAXBUTTON, HWND_TOP, SM_CYFRAME, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE,
            WM_ERASEBKGND, WM_NCDESTROY, WM_NCHITTEST, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP,
            WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WNDCLASSW, WS_CHILD, WS_EX_TRANSPARENT,
        },
    },
};

const HIT_TARGET_CLASS: *const u16 = windows_sys::w!("StationMaximizeHitTarget");
const HIT_TARGET_EVENT: &str = "station://windows-maximize-hit-target";

pub(crate) fn configure_window(window: &Window) {
    let Ok(window_handle) = window.hwnd() else {
        return;
    };
    let corner = DWMWCP_ROUND;
    let border = DWMWA_COLOR_NONE;
    // Unsupported attributes are ignored on Windows 10. Tao owns the shadow and resize borders.
    unsafe {
        DwmSetWindowAttribute(
            window_handle.0.cast(),
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            (&corner as *const i32).cast(),
            size_of::<i32>() as u32,
        );
        DwmSetWindowAttribute(
            window_handle.0.cast(),
            DWMWA_BORDER_COLOR as u32,
            (&border as *const u32).cast(),
            size_of::<u32>() as u32,
        );
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CaptionBounds {
    right: i32,
    top: i32,
    width: i32,
    height: i32,
}

#[tauri::command]
pub(crate) fn station_windows_maximize_hit_target(
    webview: Webview,
    bounds: Option<CaptionBounds>,
) -> Result<(), String> {
    if !crate::desktop_companion::desktop_window_action_allowed(webview.label()) {
        return Err("Window controls are unavailable in this view".into());
    }
    let window = webview.window();
    window
        .run_on_main_thread({
            let window = window.clone();
            move || {
                let Ok(handle) = window.hwnd() else { return };
                let bounds = bounds.filter(|_| matches!(window.is_fullscreen(), Ok(false)));
                // SAFETY: all HWND access and hit-target state stay on the window thread.
                unsafe { update_hit_target(handle.0.cast(), webview, bounds) };
            }
        })
        .map_err(|error| error.to_string())
}

struct HitTarget {
    webview: Webview,
    hovering: bool,
    pressing: bool,
}

impl HitTarget {
    fn publish(&self, state: &str) {
        let _ = self.webview.emit_to(
            EventTarget::webview(self.webview.label()),
            HIT_TARGET_EVENT,
            state,
        );
    }
}

unsafe fn update_hit_target(parent: HWND, webview: Webview, bounds: Option<CaptionBounds>) {
    unsafe {
        let mut child = FindWindowExW(parent, null_mut(), HIT_TARGET_CLASS, null());
        let mut client = RECT::default();
        let position = bounds.and_then(|bounds| {
            if GetClientRect(parent, &mut client) == 0 {
                return None;
            }
            let dpi = GetDpiForWindow(parent);
            let top_resize = if IsZoomed(parent) == 0 {
                GetSystemMetricsForDpi(SM_CYFRAME, dpi)
            } else {
                0
            };
            caption_rect(bounds, client, top_resize, dpi)
        });
        let Some(position) = position else {
            if !child.is_null() {
                ShowWindow(child, SW_HIDE);
            }
            return;
        };
        if child.is_null() {
            child = create_hit_target(parent, webview);
            if child.is_null() {
                return;
            }
        }
        SetWindowPos(
            child,
            HWND_TOP,
            position.left,
            position.top,
            position.right - position.left,
            position.bottom - position.top,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

fn caption_rect(bounds: CaptionBounds, client: RECT, top_resize: i32, dpi: u32) -> Option<RECT> {
    let CaptionBounds {
        right,
        top,
        width,
        height,
    } = bounds;
    // The renderer can reserve part of the top-right frame, never another UI surface.
    let frame_limit = i32::try_from(dpi).ok()?;
    if !(0..=frame_limit).contains(&right)
        || !(0..=frame_limit / 2).contains(&top)
        || !(1..=frame_limit).contains(&width)
        || !(1..=frame_limit).contains(&height)
    {
        return None;
    }
    let right = client.right - right;
    let left = right - width;
    let bottom = top + height;
    let top = top.max(top_resize);
    (left >= 0 && top < bottom && bottom <= client.bottom).then_some(RECT {
        left,
        top,
        right,
        bottom,
    })
}

unsafe fn create_hit_target(parent: HWND, webview: Webview) -> HWND {
    static CLASS_REGISTERED: OnceLock<bool> = OnceLock::new();
    unsafe {
        let instance = GetModuleHandleW(null());
        if !CLASS_REGISTERED.get_or_init(|| {
            RegisterClassW(&WNDCLASSW {
                hInstance: instance,
                lpszClassName: HIT_TARGET_CLASS,
                lpfnWndProc: Some(hit_target_proc),
                ..Default::default()
            }) != 0
        }) {
            return null_mut();
        }
        // WebView2 owns mouse hit testing over its pixels. A transparent sibling HWND
        // puts HTMAXBUTTON in front of the WebView without changing the HTML button.
        let child = CreateWindowExW(
            WS_EX_TRANSPARENT,
            HIT_TARGET_CLASS,
            null(),
            WS_CHILD,
            0,
            0,
            0,
            0,
            parent,
            null_mut(),
            instance,
            null(),
        );
        if !child.is_null() {
            let state = Box::new(HitTarget {
                webview,
                hovering: false,
                pressing: false,
            });
            SetWindowLongPtrW(child, GWLP_USERDATA, Box::into_raw(state) as isize);
        } else {
            log::warn!("Could not create the Windows maximize hit target");
        }
        child
    }
}

unsafe extern "system" fn hit_target_proc(
    child: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        let state = GetWindowLongPtrW(child, GWLP_USERDATA) as *mut HitTarget;
        if !state.is_null() {
            match message {
                WM_NCDESTROY => {
                    SetWindowLongPtrW(child, GWLP_USERDATA, 0);
                    drop(Box::from_raw(state));
                }
                WM_NCHITTEST => return HTMAXBUTTON as LRESULT,
                WM_ERASEBKGND => return 1,
                WM_NCMOUSEMOVE => {
                    if !(*state).hovering {
                        (*state).hovering = true;
                        (*state).publish("hover");
                        TrackMouseEvent(&mut TRACKMOUSEEVENT {
                            cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                            dwFlags: TME_LEAVE | TME_NONCLIENT,
                            hwndTrack: child,
                            dwHoverTime: 0,
                        });
                    }
                    return 0;
                }
                WM_NCMOUSELEAVE => {
                    (*state).hovering = false;
                    (*state).pressing = false;
                    (*state).publish("idle");
                    return 0;
                }
                WM_NCLBUTTONDOWN => {
                    (*state).pressing = true;
                    (*state).publish("pressed");
                    return 0;
                }
                WM_NCLBUTTONUP => {
                    if std::mem::take(&mut (*state).pressing) {
                        (*state).publish("activate");
                    }
                    return 0;
                }
                _ => {}
            }
        }
        DefWindowProcW(child, message, wparam, lparam)
    }
}

const PREVIEW_CHROME_HEIGHT: f64 = 38.0;

pub(crate) fn build_browser_preview_window(
    app: &tauri::AppHandle,
    label: &str,
    target: url::Url,
    origin: crate::BrowserPreviewOrigin,
) -> tauri::Result<Window> {
    use tauri::webview::{DownloadEvent, NewWindowResponse};
    use tauri::{LogicalPosition, WebviewBuilder, WebviewUrl, WindowBuilder, WindowEvent};

    let window = WindowBuilder::new(app, label)
        .title("Station Browser Preview")
        .decorations(false)
        .shadow(true)
        .visible(false)
        .build()?;
    let build = || -> tauri::Result<()> {
        let size = window.inner_size()?;
        let scale = window.scale_factor()?;
        let (chrome_size, content_position, content_size) = preview_bounds(size, scale, false);
        let content = window.add_child(
            WebviewBuilder::new(format!("{label}-content"), WebviewUrl::External(target))
                .incognito(true)
                .on_navigation(move |navigation| {
                    crate::browser_preview_navigation_allowed(&origin, navigation)
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_download(|_, _event: DownloadEvent<'_>| false),
            content_position,
            content_size,
        )?;
        let chrome = window.add_child(
            WebviewBuilder::new(
                format!("browser-preview-chrome-{label}"),
                WebviewUrl::App("index.html".into()),
            )
            .initialization_script(
                "window.history.replaceState(null, '', '?station-browser-preview-chrome');",
            )
            .on_new_window(|_, _| NewWindowResponse::Deny),
            LogicalPosition::new(0.0, 0.0),
            chrome_size,
        )?;
        let preview = window.clone();
        window.on_window_event(move |event| {
            if matches!(
                event,
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
            ) {
                let _ = sync_preview_bounds(&preview, &chrome, &content);
            }
        });
        window.show()
    };
    if let Err(error) = build() {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(window)
}

fn sync_preview_bounds(window: &Window, chrome: &Webview, content: &Webview) -> tauri::Result<()> {
    let fullscreen = window.is_fullscreen()?;
    let (chrome_size, content_position, content_size) =
        preview_bounds(window.inner_size()?, window.scale_factor()?, fullscreen);
    chrome.set_size(chrome_size)?;
    content.set_position(content_position)?;
    content.set_size(content_size)
}

fn preview_bounds(
    size: tauri::PhysicalSize<u32>,
    scale: f64,
    fullscreen: bool,
) -> (
    tauri::PhysicalSize<u32>,
    tauri::PhysicalPosition<i32>,
    tauri::PhysicalSize<u32>,
) {
    let chrome_height = if fullscreen {
        0
    } else {
        (PREVIEW_CHROME_HEIGHT * scale).round() as u32
    }
    .min(size.height);
    (
        tauri::PhysicalSize::new(size.width, chrome_height),
        tauri::PhysicalPosition::new(0, chrome_height as i32),
        tauri::PhysicalSize::new(size.width, size.height - chrome_height),
    )
}
