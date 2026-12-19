//! WASAPI session metadata only. Never open, read or tap a capture stream.
//!
//! A capture endpoint's session list names every process that has opened a
//! shared-mode input stream on it. Only `AudioSessionStateActive` sessions are
//! counted: that state means the stream is running now, unlike consent-store
//! timestamps or the inactive and expired sessions WASAPI keeps listing. Each
//! active session's process image is reduced to two booleans; no path, process
//! id or device name leaves this module.
use super::Activity;
use std::ffi::c_void;
use std::ptr::{null, null_mut, NonNull};
use windows_sys::core::{GUID, HRESULT};
use windows_sys::Win32::Foundation::CloseHandle;
use windows_sys::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};

const UNAVAILABLE: &str = "Activity unavailable";

/// Classify an executable basename. Exact names only: Station's own WebView2
/// host (`msedgewebview2.exe`), shared by every WebView2 app, never counts.
fn observe(activity: &mut Activity, image: &str) {
    match image {
        "chrome.exe" | "msedge.exe" | "firefox.exe" | "brave.exe" | "arc.exe" => {
            activity.browser = true
        }
        "zoom.exe"
        | "ms-teams.exe"
        | "teams.exe"
        | "slack.exe"
        | "discord.exe"
        | "ciscocollabhost.exe"
        | "webexmta.exe"
        | "atmgr.exe" => activity.communication = true,
        _ => {}
    }
}

/// Lower-cased final component of a Win32 image path, or `None` when the
/// path is not valid UTF-16 or has no file name.
fn basename(path: &[u16]) -> Option<String> {
    let path = String::from_utf16(path).ok()?;
    let name = path.rsplit(['\\', '/']).next()?;
    (!name.is_empty()).then(|| name.to_ascii_lowercase())
}

const CLSID_MM_DEVICE_ENUMERATOR: GUID = GUID::from_u128(0xbcde0395_e52f_467c_8e3d_c4579291692e);
const IID_IMM_DEVICE_ENUMERATOR: GUID = GUID::from_u128(0xa95664d2_9614_4f35_a746_de8db63617e6);
const IID_IAUDIO_SESSION_MANAGER2: GUID = GUID::from_u128(0x77aa99a0_1bd6_484f_8bc7_2c654c9a9b6f);
const IID_IAUDIO_SESSION_CONTROL2: GUID = GUID::from_u128(0xbfb7ff88_7239_4fc9_8fa2_07c950be9c6d);
const COINIT_MULTITHREADED: u32 = 0;
const RPC_E_CHANGED_MODE: HRESULT = 0x8001_0106_u32 as HRESULT;
const CLSCTX_ALL: u32 = 0x17;
const E_CAPTURE: i32 = 1;
const DEVICE_STATE_ACTIVE: u32 = 1;
const AUDIO_SESSION_STATE_ACTIVE: i32 = 1;
const S_OK: HRESULT = 0;
const S_FALSE: HRESULT = 1;
const MAX_ENDPOINTS: u32 = 64;
const MAX_SESSIONS: i32 = 4096;

#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(reserved: *const c_void, coinit: u32) -> HRESULT;
    fn CoUninitialize();
    fn CoCreateInstance(
        clsid: *const GUID,
        outer: *mut c_void,
        context: u32,
        iid: *const GUID,
        out: *mut *mut c_void,
    ) -> HRESULT;
}

fn check(status: HRESULT) -> Result<(), &'static str> {
    if status < 0 {
        Err(UNAVAILABLE)
    } else {
        Ok(())
    }
}

/// Per-call COM initialization, balanced on drop. Blocking-pool threads are
/// reused, so the apartment must not outlive the call that entered it.
struct Apartment(bool);
impl Apartment {
    fn enter() -> Result<Self, &'static str> {
        // SAFETY: reserved must be null; the matching uninitialize runs on drop
        // of this thread-bound guard only when this call initialized COM.
        match unsafe { CoInitializeEx(null(), COINIT_MULTITHREADED) } {
            S_OK | S_FALSE => Ok(Self(true)),
            // Already an STA on this thread: usable for these synchronous
            // calls, and not ours to uninitialize.
            RPC_E_CHANGED_MODE => Ok(Self(false)),
            _ => Err(UNAVAILABLE),
        }
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: balances the successful CoInitializeEx in enter().
            unsafe { CoUninitialize() }
        }
    }
}

/// An owned COM interface pointer, released on drop.
struct Com(NonNull<c_void>);
impl Com {
    fn new(raw: *mut c_void) -> Result<Self, &'static str> {
        NonNull::new(raw).map(Self).ok_or(UNAVAILABLE)
    }
    /// # Safety
    /// `F` must be the exact `extern "system"` signature of vtable slot
    /// `index` of the interface this pointer was obtained as.
    unsafe fn method<F: Copy>(&self, index: usize) -> F {
        const { assert!(size_of::<F>() == size_of::<*const c_void>()) };
        let vtable = *self.0.as_ptr().cast::<*const *const c_void>();
        std::mem::transmute_copy(&*vtable.add(index))
    }
    fn this(&self) -> *mut c_void {
        self.0.as_ptr()
    }
}
impl Drop for Com {
    fn drop(&mut self) {
        // SAFETY: IUnknown::Release is slot 2 of every COM interface.
        unsafe { self.method::<unsafe extern "system" fn(*mut c_void) -> u32>(2)(self.this()) };
    }
}

/// Runs a call that returns one interface through its final out-pointer and
/// takes ownership of it. On failure the out-pointer is never trusted.
fn out(call: impl FnOnce(*mut *mut c_void) -> HRESULT) -> Result<Com, &'static str> {
    let mut raw = null_mut();
    check(call(&mut raw))?;
    Com::new(raw)
}

type Out = unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT;
type QueryInterface =
    unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT;
type EnumAudioEndpoints =
    unsafe extern "system" fn(*mut c_void, i32, u32, *mut *mut c_void) -> HRESULT;
type GetCountU32 = unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT;
type GetCountI32 = unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT;
type ItemU32 = unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> HRESULT;
type ItemI32 = unsafe extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> HRESULT;
type Activate = unsafe extern "system" fn(
    *mut c_void,
    *const GUID,
    u32,
    *const c_void,
    *mut *mut c_void,
) -> HRESULT;
type GetI32 = unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT;
type GetU32 = unsafe extern "system" fn(*mut c_void, *mut u32) -> HRESULT;

fn enumerator() -> Result<Com, &'static str> {
    // SAFETY: standard MMDevice enumerator creation into a local out-pointer.
    out(|raw| unsafe {
        CoCreateInstance(
            &CLSID_MM_DEVICE_ENUMERATOR,
            null_mut(),
            CLSCTX_ALL,
            &IID_IMM_DEVICE_ENUMERATOR,
            raw,
        )
    })
}

/// Process ids of every running shared-mode capture session on every active
/// input endpoint. Any failed query fails the whole sample: a partial list
/// could report silence while an app is listening.
fn active_capture_processes(enumerator: &Com) -> Result<Vec<u32>, &'static str> {
    let mut pids = Vec::new();
    // SAFETY: every vtable index and signature below is taken from the
    // mmdeviceapi.h / audiopolicy.h interface the pointer was obtained as:
    // IMMDeviceEnumerator 3 EnumAudioEndpoints; IMMDeviceCollection 3 GetCount,
    // 4 Item; IMMDevice 3 Activate; IAudioSessionManager2 5 GetSessionEnumerator;
    // IAudioSessionEnumerator 3 GetCount, 4 GetSession; IAudioSessionControl
    // 3 GetState; IAudioSessionControl2 14 GetProcessId. Out-pointers are owned
    // by `Com` immediately; counts are bounded before use.
    unsafe {
        let devices = out(|slot| {
            enumerator.method::<EnumAudioEndpoints>(3)(
                enumerator.this(),
                E_CAPTURE,
                DEVICE_STATE_ACTIVE,
                slot,
            )
        })?;
        let mut endpoints = 0u32;
        check(devices.method::<GetCountU32>(3)(
            devices.this(),
            &mut endpoints,
        ))?;
        if endpoints > MAX_ENDPOINTS {
            return Err(UNAVAILABLE);
        }
        for index in 0..endpoints {
            let device = out(|slot| devices.method::<ItemU32>(4)(devices.this(), index, slot))?;
            let manager = out(|slot| {
                device.method::<Activate>(3)(
                    device.this(),
                    &IID_IAUDIO_SESSION_MANAGER2,
                    CLSCTX_ALL,
                    null(),
                    slot,
                )
            })?;
            let sessions = out(|slot| manager.method::<Out>(5)(manager.this(), slot))?;
            let mut count = 0i32;
            check(sessions.method::<GetCountI32>(3)(
                sessions.this(),
                &mut count,
            ))?;
            if !(0..=MAX_SESSIONS).contains(&count) {
                return Err(UNAVAILABLE);
            }
            for session in 0..count {
                let control =
                    out(|slot| sessions.method::<ItemI32>(4)(sessions.this(), session, slot))?;
                let mut state = 0i32;
                check(control.method::<GetI32>(3)(control.this(), &mut state))?;
                if state != AUDIO_SESSION_STATE_ACTIVE {
                    continue;
                }
                let control2 = out(|slot| {
                    control.method::<QueryInterface>(0)(
                        control.this(),
                        &IID_IAUDIO_SESSION_CONTROL2,
                        slot,
                    )
                })?;
                let mut pid = 0u32;
                // AUDCLNT_S_NO_SINGLE_PROCESS is a success code whose id names
                // only the initial process of a cross-process session; it is
                // not attributable, so only a plain S_OK counts.
                if control2.method::<GetU32>(14)(control2.this(), &mut pid) == S_OK && pid != 0 {
                    pids.push(pid);
                }
            }
        }
    }
    Ok(pids)
}

fn image_name(pid: u32) -> Option<String> {
    // SAFETY: limited query access to read the image path only; the handle is
    // closed before returning and the buffer length is passed in and out.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut path = vec![0u16; 32768];
        let mut len = path.len() as u32;
        let ok =
            QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, path.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len as usize > path.len() {
            return None;
        }
        basename(&path[..len as usize])
    }
}

pub(super) fn available() -> bool {
    Apartment::enter()
        .and_then(|_apartment| enumerator().map(drop))
        .is_ok()
}

pub(super) fn sample() -> Result<Activity, &'static str> {
    let _apartment = Apartment::enter()?;
    let pids = active_capture_processes(&enumerator()?)?;
    let own = std::process::id();
    let mut result = Activity::default();
    for pid in pids.into_iter().filter(|pid| *pid != own) {
        // An unreadable image (exited, or elevated beyond limited query
        // access) cannot be attributed, so it adds nothing.
        if let Some(image) = image_name(pid) {
            observe(&mut result, &image);
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }

    #[test]
    fn classifies_exact_images_and_ignores_webview_hosts_and_lookalikes() {
        let mut snapshot = Activity::default();
        for path in [
            r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\msedgewebview2.exe",
            r"C:\Program Files\Station\station.exe",
            r"C:\Tools\chrome.exe.bak",
            r"C:\Tools\notzoom.exe",
            r"C:\Tools\chrome",
        ] {
            observe(&mut snapshot, &basename(&wide(path)).unwrap());
        }
        assert_eq!(snapshot, Activity::default());
        observe(
            &mut snapshot,
            &basename(&wide(
                r"C:\Program Files\Google\Chrome\Application\Chrome.EXE",
            ))
            .unwrap(),
        );
        assert_eq!(
            snapshot,
            Activity {
                browser: true,
                communication: false
            }
        );
        observe(
            &mut snapshot,
            &basename(&wide(r"C:\Users\a\AppData\Roaming\Zoom\bin\Zoom.exe")).unwrap(),
        );
        assert_eq!(
            serde_json::to_value(snapshot).unwrap(),
            serde_json::json!({"browser":true,"communication":true})
        );
    }

    #[test]
    fn each_supported_image_maps_to_exactly_its_indicator() {
        for (image, browser) in [
            ("chrome.exe", true),
            ("msedge.exe", true),
            ("firefox.exe", true),
            ("brave.exe", true),
            ("arc.exe", true),
            ("zoom.exe", false),
            ("ms-teams.exe", false),
            ("teams.exe", false),
            ("slack.exe", false),
            ("discord.exe", false),
            ("ciscocollabhost.exe", false),
            ("webexmta.exe", false),
            ("atmgr.exe", false),
        ] {
            let mut snapshot = Activity::default();
            observe(&mut snapshot, image);
            let expected = Activity {
                browser,
                communication: !browser,
            };
            assert_eq!(snapshot, expected, "{image}");
        }
    }

    #[test]
    fn basename_rejects_invalid_or_empty_paths() {
        assert_eq!(basename(&[0xD800]), None);
        assert_eq!(basename(&wide(r"C:\dir\")), None);
        assert_eq!(basename(&wide("")), None);
    }

    #[test]
    fn com_guids_match_the_windows_sdk() {
        let iid = IID_IAUDIO_SESSION_MANAGER2;
        assert_eq!(
            (iid.data1, iid.data2, iid.data3),
            (0x77aa99a0, 0x1bd6, 0x484f)
        );
        assert_eq!(iid.data4, [0x8b, 0xc7, 0x2c, 0x65, 0x4c, 0x9a, 0x9b, 0x6f]);
    }

    /// Host evidence: the MMDevice enumerator exists on every supported
    /// Windows SKU, and enumerating input sessions succeeds even when no
    /// capture endpoint is active.
    #[cfg(windows)]
    #[test]
    fn detects_installed_wasapi_session_support() {
        assert!(available());
        assert!(sample().is_ok());
    }
}
