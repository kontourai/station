//! Closing a large data folder to other accounts takes a while, once, and the
//! app has no window of its own yet. The local helper says when it takes long
//! (packages/shared/src/data-folder-wait.ts); a dialog of Windows' own tells
//! the person until the helper says that it is over.

const LONG: &[u8] = b"station-data-folder-wait\n";
const OVER: &[u8] = b"station-data-folder-wait-over\n";

/// Reads the helper's stderr piece by piece and shows the notice meanwhile.
#[derive(Default)]
pub(crate) struct DataFolderNotice {
    line: Vec<u8>,
    #[cfg(target_os = "windows")]
    window: Option<window::Notice>,
}

impl DataFolderNotice {
    pub(crate) fn hear(&mut self, piece: &[u8]) {
        for shown in self.states(piece) {
            #[cfg(target_os = "windows")]
            {
                self.window = if shown { window::Notice::show() } else { None };
            }
            #[cfg(not(target_os = "windows"))]
            let _ = shown;
        }
    }

    fn states(&mut self, piece: &[u8]) -> Vec<bool> {
        let mut states = Vec::new();
        for &byte in piece {
            // Longer lines are none of these; their end is dropped.
            if self.line.len() <= OVER.len() {
                self.line.push(byte);
            }
            if byte == b'\n' {
                if self.line == LONG {
                    states.push(true);
                } else if self.line == OVER {
                    states.push(false);
                }
                self.line.clear();
            }
        }
        states
    }
}

#[cfg(target_os = "windows")]
mod window {
    use std::mem::size_of;
    use std::ptr::null_mut;
    use std::sync::mpsc::{channel, Sender};
    use std::thread::JoinHandle;
    use std::time::{Duration, Instant};
    use windows_sys::core::HRESULT;
    use windows_sys::w;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows_sys::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TDF_SHOW_MARQUEE_PROGRESS_BAR,
        TDF_SIZE_TO_CONTENT, TDM_CLICK_BUTTON, TDM_SET_PROGRESS_BAR_MARQUEE, TDN_CREATED,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, SendMessageW};

    /// Together the words of `DATA_FOLDER_WAIT` in data-folder-wait.ts.
    pub(super) const LINES: [&str; 2] = [
        "Station is making your data folder private to your account.",
        "This is normal and can take a minute.",
    ];
    /// Windows always puts a button there. This one only takes the dialog away.
    pub(super) const HIDE: i32 = 100;
    /// Long enough to be read a little, should the end come right after.
    const AT_LEAST: Duration = Duration::from_millis(1_500);

    /// Windows' own dialog, on a thread of its own while the app waits.
    pub(super) struct Notice {
        window: isize,
        since: Instant,
        thread: Option<JoinHandle<()>>,
    }

    impl Notice {
        pub(super) fn show() -> Option<Self> {
            let (tell, told) = channel();
            let thread = std::thread::spawn(move || run(tell));
            // Ends as well when Windows doesn't show it: then `tell` is gone.
            let Ok(window) = told.recv() else {
                log::warn!("could not show that the data folder takes a while");
                return None;
            };
            Some(Self {
                window,
                since: Instant::now(),
                thread: Some(thread),
            })
        }
    }

    impl Drop for Notice {
        fn drop(&mut self) {
            // Nobody waits for the thread that hears the helper.
            std::thread::sleep(AT_LEAST.saturating_sub(self.since.elapsed()));
            let Some(thread) = self.thread.take() else {
                return;
            };
            // It has ended when somebody hid the dialog.
            if !thread.is_finished() {
                // SAFETY: only a message to the dialog of that thread.
                unsafe {
                    PostMessageW(
                        self.window as HWND,
                        TDM_CLICK_BUTTON as u32,
                        HIDE as WPARAM,
                        0,
                    )
                };
            }
            let _ = thread.join();
        }
    }

    fn run(tell: Sender<isize>) {
        let [first, second] = LINES.map(|line| line.encode_utf16().chain([0]).collect::<Vec<_>>());
        let hide = TASKDIALOG_BUTTON {
            nButtonID: HIDE,
            pszButtonText: w!("Hide"),
        };
        let config = TASKDIALOGCONFIG {
            cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
            dwFlags: TDF_SHOW_MARQUEE_PROGRESS_BAR | TDF_SIZE_TO_CONTENT,
            pszWindowTitle: w!("Station"),
            pszMainInstruction: first.as_ptr(),
            pszContent: second.as_ptr(),
            cButtons: 1,
            pButtons: &hide,
            pfCallback: Some(created),
            lpCallbackData: &tell as *const Sender<isize> as isize,
            ..Default::default()
        };
        // SAFETY: all that `config` points to lives until the dialog has ended.
        unsafe { TaskDialogIndirect(&config, null_mut(), null_mut(), null_mut()) };
    }

    unsafe extern "system" fn created(
        window: HWND,
        message: u32,
        _: WPARAM,
        _: LPARAM,
        tell: isize,
    ) -> HRESULT {
        if message == TDN_CREATED as u32 {
            // SAFETY: `run` passes its sender and waits for the dialog's end.
            unsafe {
                SendMessageW(window, TDM_SET_PROGRESS_BAR_MARQUEE as u32, 1, 0);
                let _ = (*(tell as *const Sender<isize>)).send(window as isize);
            }
        }
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHARED: &str = include_str!("../../packages/shared/src/data-folder-wait.ts");

    #[test]
    fn hears_both_lines_in_any_pieces_and_nothing_else() {
        let all = b"(node:1) Warning\nstation-data-folder-wait\nxstation-data-folder-wait\nstation-home-progress\nstation-data-folder-wait-over\n";
        for size in [1, 7, all.len()] {
            let mut notice = DataFolderNotice::default();
            let heard: Vec<bool> = all
                .chunks(size)
                .flat_map(|piece| notice.states(piece))
                .collect();
            assert_eq!(heard, [true, false], "in pieces of {size}");
        }
        let mut notice = DataFolderNotice::default();
        assert!(notice.states(&[b'x'; 5_000]).is_empty());
        assert!(notice.line.len() <= OVER.len() + 1);
    }

    #[test]
    fn listens_for_the_lines_the_helper_writes() {
        for line in [LONG, OVER] {
            let line = std::str::from_utf8(line).unwrap().trim_end();
            assert!(SHARED.contains(&format!("'{line}'")), "{line}");
        }
        #[cfg(target_os = "windows")]
        assert!(SHARED.contains(&window::LINES.join(" ")));
    }

    /// Through the call that waits for the helper, as at the app's start. How
    /// it looks is up to a person.
    #[cfg(target_os = "windows")]
    #[test]
    fn is_there_while_the_helper_says_so_and_only_before_a_start() {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        use windows_sys::Win32::UI::Controls::TDM_CLICK_BUTTON;
        use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowW, PostMessageW};

        // SAFETY: only asks for a dialog with this title.
        let find = || unsafe { FindWindowW(windows_sys::w!("#32770"), windows_sys::w!("Station")) };
        let there = || !find().is_null();
        let seen_and_left = |operation: &'static str, script: &'static str, hide: bool| {
            let helper = std::thread::spawn(move || {
                let mut command =
                    Command::new(crate::windows_path_trust::powershell_path().unwrap());
                command
                    .args(["-NoProfile", "-NonInteractive", "-Command", script])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null());
                crate::apply_no_window(&mut command);
                crate::execute_registry_bridge_command(command, operation, serde_json::json!({}))
            });
            let begun = Instant::now();
            let (mut first, mut left, mut again) = (None, None, false);
            while !helper.is_finished() && begun.elapsed() < Duration::from_secs(30) {
                let now = there();
                if now && first.is_none() {
                    first = Some(Instant::now());
                    if hide {
                        // SAFETY: presses the button of that dialog.
                        unsafe {
                            PostMessageW(find(), TDM_CLICK_BUTTON as u32, window::HIDE as usize, 0)
                        };
                    }
                }
                again |= now && left.is_some();
                if !now && left.is_none() {
                    left = first.map(|first| first.elapsed());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(helper.join().unwrap().is_ok(), "{operation}");
            assert!(!again, "{operation}");
            (first.is_some(), left)
        };
        const START: &str = "ensureHomeSchemaAndIdentity";
        const AT_ONCE: &str = r#"[Console]::In.ReadToEnd() | Out-Null; [Console]::Error.Write("station-data-folder-wait`n"); [Console]::Error.Write("station-data-folder-wait-over`n"); Start-Sleep 4; [Console]::Out.Write('{"ok":true}')"#;
        const LONG: &str = r#"[Console]::In.ReadToEnd() | Out-Null; [Console]::Error.Write("station-data-folder-wait`n"); Start-Sleep 3; [Console]::Error.Write("station-data-folder-wait-over`n"); Start-Sleep 1; [Console]::Out.Write('{"ok":true}')"#;
        // Also when it is over at once, it doesn't flash by.
        let (seen, stayed) = seen_and_left(START, AT_ONCE, false);
        assert!(seen);
        assert!(stayed.unwrap() >= Duration::from_secs(1), "{stayed:?}");
        // Hidden by the person: the helper goes on, and it doesn't come back.
        let (seen, stayed) = seen_and_left(START, LONG, true);
        assert!(seen);
        assert!(stayed.unwrap() < Duration::from_secs(1), "{stayed:?}");
        assert_eq!(seen_and_left("read", AT_ONCE, false), (false, None));
        assert!(!there());
    }
}
