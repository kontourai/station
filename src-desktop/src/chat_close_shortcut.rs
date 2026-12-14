use objc2::MainThreadMarker;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags};
use std::{ptr::NonNull, sync::atomic::Ordering};
use tauri::{AppHandle, Manager, WebviewWindow};

const OFFER_CLOSE_TAB: &str = r#"
    !(document.activeElement ?? document.body ?? document).dispatchEvent(
        new KeyboardEvent('station:desktop-close-tab', {
            key: 'w', metaKey: true, bubbles: true, cancelable: true
        })
    )
"#;

// The native menu must keep Close Window for clicks, the startup cover, and
// other windows. Offer only the focused main window's plain Cmd-W to the tab shortcuts.
pub(super) fn install(app: AppHandle, marker: MainThreadMarker) {
    let handler = block2::RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: AppKit supplies an NSEvent valid for the duration of this block.
        let key = unsafe { event.as_ref() };
        let relevant = NSEventModifierFlags::Command
            | NSEventModifierFlags::Control
            | NSEventModifierFlags::Option
            | NSEventModifierFlags::Shift;
        if key.modifierFlags() & relevant != NSEventModifierFlags::Command {
            return event.as_ptr();
        }
        let characters = key
            .charactersIgnoringModifiers()
            .map(|characters| characters.to_string())
            .unwrap_or_default();
        if super::command_shortcut_key(&characters, key.keyCode()) != Some('w')
            || super::NATIVE_STARTUP_COVER_KEY_MONITOR.with(|monitor| monitor.borrow().is_some())
            || !app
                .try_state::<super::NativeStartupBootstrap>()
                .is_some_and(|bootstrap| bootstrap.renderer_mounted.load(Ordering::Acquire))
        {
            return event.as_ptr();
        }
        let Some((window, native)) = app.get_webview_window("main").zip(key.window(marker)) else {
            return event.as_ptr();
        };
        if !window.ns_window().is_ok_and(|handle| {
            std::ptr::eq(
                handle.cast_const(),
                (&*native as *const objc2_app_kit::NSWindow).cast(),
            )
        }) || !native.isKeyWindow()
            || native.attachedSheet().is_some()
        {
            return event.as_ptr();
        }

        if !key.isARepeat() {
            let fallback = window.clone();
            if window
                .eval_with_callback(OFFER_CLOSE_TAB, move |handled| {
                    if handled != "true" {
                        perform_window_close(&fallback);
                    }
                })
                .is_err()
            {
                return event.as_ptr();
            }
        }
        std::ptr::null_mut()
    });
    // SAFETY: setup runs on the main thread. AppKit retains the process-lifetime
    // monitor and this block returns either the original event or null.
    if unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &handler)
    }
    .is_none()
    {
        log::warn!("Could not install the macOS chat close shortcut");
    }
}

fn perform_window_close(window: &WebviewWindow) {
    let target = window.clone();
    if let Err(error) = window.run_on_main_thread(move || {
        if let Ok(handle) = target.ns_window() {
            // SAFETY: Tauri supplies an autoreleased NSWindow on the main thread.
            let native = unsafe { &*handle.cast::<objc2_app_kit::NSWindow>() };
            native.performClose(None);
        }
    }) {
        log::warn!("Could not close the Station window: {error}");
    }
}
