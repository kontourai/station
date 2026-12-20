//! Core Audio process metadata only. Never create a tap, stream or audio unit.
use super::Activity;
use std::ffi::{c_char, c_void};
use std::ptr::null;

#[repr(C)]
struct Address {
    selector: u32,
    scope: u32,
    element: u32,
}

fn address(key: &[u8; 4]) -> Address {
    Address {
        selector: u32::from_be_bytes(*key),
        scope: u32::from_be_bytes(*b"glob"),
        element: 0,
    }
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectHasProperty(id: u32, key: &Address) -> u8;
    fn AudioObjectGetPropertyDataSize(
        id: u32,
        key: &Address,
        n: u32,
        qualifier: *const c_void,
        size: &mut u32,
    ) -> i32;
    fn AudioObjectGetPropertyData(
        id: u32,
        key: &Address,
        n: u32,
        qualifier: *const c_void,
        size: &mut u32,
        value: *mut c_void,
    ) -> i32;
}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringGetCString(s: *const c_void, data: *mut c_char, len: isize, encoding: u32) -> u8;
    fn CFRelease(s: *const c_void);
}

const SYSTEM: u32 = 1;
const PROCESSES: &[u8; 4] = b"prs#";
pub(super) fn available() -> bool {
    // SAFETY: AudioObjectHasProperty only reads the address for this call.
    unsafe { AudioObjectHasProperty(SYSTEM, &address(PROCESSES)) != 0 }
}

fn bundle(process: u32) -> Option<String> {
    let mut value: *const c_void = null();
    let mut size = size_of_val(&value) as u32;
    let mut buffer = [0u8; 512];
    // SAFETY: kAudioProcessPropertyBundleID returns a caller-owned CFString.
    // The output slot is pointer-sized, the UTF-8 buffer lives through the copy.
    unsafe {
        if AudioObjectGetPropertyData(
            process,
            &address(b"pbid"),
            0,
            null(),
            &mut size,
            (&raw mut value).cast(),
        ) != 0
            || value.is_null()
        {
            return None;
        }
        let copied = CFStringGetCString(
            value,
            buffer.as_mut_ptr().cast(),
            buffer.len() as isize,
            0x08000100,
        );
        CFRelease(value);
        if copied == 0 {
            return None;
        }
    }
    let end = buffer.iter().position(|byte| *byte == 0)?;
    Some(
        std::str::from_utf8(&buffer[..end])
            .ok()?
            .to_ascii_lowercase(),
    )
}

pub(super) fn sample() -> Result<Activity, &'static str> {
    let key = address(PROCESSES);
    let mut size = 0;
    let mut ids = Vec::<u32>::new();
    // SAFETY: Only request AudioObjectIDs. The list can shrink between reads,
    // or grow and fail the second read. Never walk beyond the returned bytes.
    unsafe {
        if AudioObjectGetPropertyDataSize(SYSTEM, &key, 0, null(), &mut size) != 0
            || size > 65536
            || size % 4 != 0
        {
            return Err("Activity unavailable");
        }
        if size == 0 {
            return Ok(Activity::default());
        }
        ids.resize(size as usize / 4, 0);
        if AudioObjectGetPropertyData(SYSTEM, &key, 0, null(), &mut size, ids.as_mut_ptr().cast())
            != 0
        {
            return Err("Activity unavailable");
        }
    }
    let mut result = Activity::default();
    for process in ids.into_iter().take(size as usize / 4) {
        let mut active = 0u32;
        let mut len = 4;
        // SAFETY: kAudioProcessPropertyIsRunningInput writes one UInt32.
        let status = unsafe {
            AudioObjectGetPropertyData(
                process,
                &address(b"piri"),
                0,
                null(),
                &mut len,
                (&raw mut active).cast(),
            )
        };
        if status == 0 && active != 0 {
            if let Some(id) = bundle(process) {
                result.observe(&id);
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
#[test]
fn detects_installed_core_audio_support() {
    assert!(available());
    assert!(sample().is_ok());
}
