//! The client must lock the same profiles.json as the CLI before a host is
//! installed. Preserve packages/shared/src/process-identity.mjs wire values.
//! A failed observation is never proof that a PID was reused.

pub(super) fn birth(pid: u32) -> Option<String> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    observe(pid)
}

#[cfg(target_os = "macos")]
fn observe(pid: u32) -> Option<String> {
    use std::mem::{size_of, MaybeUninit};
    let mut info = MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: the buffer belongs to this call and is read only on a full
    // PROC_PIDTBSDINFO response for the requested process.
    let written = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if written != size {
        return None;
    }
    let info = unsafe { info.assume_init() };
    if info.pbi_pid != pid || info.pbi_start_tvsec == 0 {
        return None;
    }
    let started = chrono::DateTime::from_timestamp(i64::try_from(info.pbi_start_tvsec).ok()?, 0)?;
    // LC_ALL=C TZ=UTC ps -o lstart=, including the space-padded day.
    Some(started.format("%a %b %e %T %Y").to_string())
}

#[cfg(target_os = "linux")]
fn observe(pid: u32) -> Option<String> {
    let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
    linux_fingerprint(&stat, &boot)
}

#[cfg(any(target_os = "linux", test))]
fn linux_fingerprint(stat: &[u8], boot: &str) -> Option<String> {
    // The comm field can contain spaces, ')' and non-UTF-8 bytes.
    let end = stat.iter().rposition(|b| *b == b')')?;
    let start = std::str::from_utf8(&stat[end + 1..])
        .ok()?
        .split_ascii_whitespace()
        .nth(19)?;
    let boot = boot.trim();
    if boot.is_empty() || !start.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(format!("linux:{boot}:{start}"))
}

#[cfg(windows)]
fn observe(pid: u32) -> Option<String> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, FILETIME},
        System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    // SAFETY: the handle is used only to read process times, and closed on
    // both outcomes. The four FILETIME pointers refer to distinct storage.
    let mut times = [FILETIME::default(); 4];
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let [created, exited, kernel, user] = &mut times;
        let ok = GetProcessTimes(handle, created, exited, kernel, user);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
    }
    let ticks = (u64::from(times[0].dwHighDateTime) << 32) | u64::from(times[0].dwLowDateTime);
    windows_fingerprint(ticks)
}

#[cfg(any(windows, test))]
fn windows_fingerprint(ticks: u64) -> Option<String> {
    // FILETIME counts 100ns intervals from 1601. The CLI truncates to
    // microseconds but prints seven fractional digits.
    let micros = ticks.checked_sub(116_444_736_000_000_000)? / 10;
    let started = chrono::DateTime::from_timestamp_micros(i64::try_from(micros).ok()?)?;
    Some(started.format("%Y-%m-%dT%H:%M:%S.%6f0Z").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_birth_matches_the_cli_for_a_live_owner() {
        let pid = std::process::id();
        let expected = std::process::Command::new("node")
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .args(["--input-type=module", "-e", "import {lookupProcessBirthFingerprint} from '../packages/shared/src/process-identity.mjs'; const value = lookupProcessBirthFingerprint(process.ppid); if (!value) process.exit(1); process.stdout.write(value);"])
            .output().expect("Node required for CLI compatibility check");
        assert!(expected.status.success(), "{:?}", expected.stderr);
        assert_eq!(
            birth(pid).unwrap(),
            String::from_utf8(expected.stdout).unwrap()
        );
        assert_eq!(birth(0), None);
    }

    #[test]
    fn windows_ticks_and_linux_process_names_keep_their_wire_format() {
        assert_eq!(
            windows_fingerprint(116_444_736_001_234_567).as_deref(),
            Some("1970-01-01T00:00:00.1234560Z")
        );
        assert_eq!(windows_fingerprint(0), None);
        assert_eq!(
            linux_fingerprint(
                b"42 (weird ) name\xff) S 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 789 23",
                "abc\n"
            )
            .as_deref(),
            Some("linux:abc:789")
        );
        assert_eq!(linux_fingerprint(b"42 (truncated) S", "abc"), None);
    }
}
