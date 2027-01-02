//! Bounded, process-owned recovery of PATH for GUI-launched desktop commands.
use std::io::{ErrorKind, Read};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const RETRY_FLOOR: Duration = Duration::from_secs(30);

#[derive(Default)]
struct LoginPathState {
    path: Option<String>,
    failed_at: Option<Instant>,
}

struct LoginPath(std::sync::Mutex<LoginPathState>);

impl LoginPath {
    fn resolve(&self, shell: &str) -> String {
        let mut cached = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(path) = &cached.path {
            return path.clone();
        }
        if cached
            .failed_at
            .is_none_or(|failed| failed.elapsed() >= RETRY_FLOOR)
        {
            if let Some(path) = resolve_path(shell) {
                cached.path = Some(path.clone());
                cached.failed_at = None;
                return path;
            }
            cached.failed_at = Some(Instant::now());
        }
        // Never retain fallback PATH: recovery is retried after the floor.
        std::env::var("PATH").unwrap_or_default()
    }

    fn invalidate(&self) {
        *self.0.lock().unwrap_or_else(|error| error.into_inner()) = LoginPathState::default();
    }
}

static LOGIN_PATH: LoginPath = LoginPath(std::sync::Mutex::new(LoginPathState {
    path: None,
    failed_at: None,
}));

pub(super) fn cached_path() -> String {
    // The WebDriver runner already chose Node and filtered out host engines.
    // A login shell can put system tools back ahead of that isolated PATH.
    #[cfg(all(feature = "webdriver", debug_assertions))]
    if std::env::var("STATION_DISABLE_LOGIN_PATH_RESOLVE").as_deref() == Ok("1") {
        return std::env::var("PATH").unwrap_or_default();
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    LOGIN_PATH.resolve(&shell)
}

pub(super) fn invalidate_path() {
    LOGIN_PATH.invalidate();
}

struct OwnedShell(Child);
impl Drop for OwnedShell {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            // The unreaped leader still owns this id; only our newly created
            // process group is signalled. Never match a process by its name.
            unsafe {
                libc::kill(-(self.0.id() as i32), libc::SIGKILL);
            }
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

pub(super) fn resolve_path(shell: &str) -> Option<String> {
    let mut command = Command::new(shell);
    // Framing excludes startup banners; quoting preserves spaces and glob chars.
    command.args(["-ilc", "printf '\\036%s\\037' \"$PATH\""]);
    capture_path(command, Duration::from_secs(5))
}

fn capture_path(mut command: Command, budget: Duration) -> Option<String> {
    const MAX_BYTES: usize = 64 * 1024;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0);
    let mut child = OwnedShell(command.spawn().ok()?);
    let mut stdout = child.0.stdout.take()?;
    let fd = stdout.as_raw_fd();
    // Nonblocking reads keep the same deadline in charge when a shell or one
    // of its startup children retains the output pipe without writing.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return None;
    }
    let start = Instant::now();
    let mut bytes = Vec::new();
    let mut chunk = [0; 4096];
    let mut exited: Option<std::process::ExitStatus> = None;
    loop {
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => {
                    if bytes.len() + count > MAX_BYTES {
                        return None;
                    }
                    bytes.extend_from_slice(&chunk[..count]);
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => break,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(_) => return None,
            }
        }
        if let Some(status) = exited {
            if !status.success() {
                return None;
            }
            let end = bytes.iter().rposition(|byte| *byte == 0x1f)?;
            let begin = bytes[..end].iter().rposition(|byte| *byte == 0x1e)?;
            let path = String::from_utf8(bytes[begin + 1..end].to_vec()).ok()?;
            return (!path.is_empty()).then_some(path);
        }
        if let Some(status) = child.0.try_wait().ok()? {
            // Drain again after observing exit: the child may have written
            // between our WouldBlock observation and try_wait.
            exited = Some(status);
            continue;
        }
        if start.elapsed() >= budget {
            return None;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    fn shell(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }

    fn write_shell_fixture(path: &Path, script: &str) {
        // A parallel fork from the test process must not inherit a writable
        // descriptor to the script that the login-path lookup will execute.
        let status = shell(r#"printf '%s' "$1" > "$2""#)
            .args(["shell-fixture", script])
            .arg(path)
            .status()
            .expect("start shell fixture writer");
        assert!(status.success(), "shell fixture writer failed: {status}");
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn resolves_once_until_explicit_refresh() {
        let directory = tempfile::tempdir().unwrap();
        let shell = directory.path().join("shell");
        let calls = directory.path().join("calls");
        let write_shell = |path: &str| {
            write_shell_fixture(
                &shell,
                &format!(
                    "#!/bin/sh\necho call >> \"${{0%/*}}/calls\"\nprintf '\\036%s\\037' '{path}'\n",
                ),
            );
        };
        let cache = LoginPath(std::sync::Mutex::new(LoginPathState::default()));
        write_shell("/first:/usr/bin");
        assert_eq!(cache.resolve(shell.to_str().unwrap()), "/first:/usr/bin");
        write_shell("/updated:/usr/bin");
        assert_eq!(cache.resolve(shell.to_str().unwrap()), "/first:/usr/bin");
        assert_eq!(std::fs::read_to_string(&calls).unwrap(), "call\n");
        cache.invalidate();
        assert_eq!(cache.resolve(shell.to_str().unwrap()), "/updated:/usr/bin");
        assert_eq!(std::fs::read_to_string(&calls).unwrap(), "call\ncall\n");
    }
    #[test]
    fn failed_lookup_retries_after_floor_without_caching_fallback() {
        let directory = tempfile::tempdir().unwrap();
        let shell = directory.path().join("shell");
        let cache = LoginPath(std::sync::Mutex::new(LoginPathState::default()));
        let fallback = std::env::var("PATH").unwrap_or_default();
        assert_eq!(cache.resolve(shell.to_str().unwrap()), fallback);
        write_shell_fixture(
            &shell,
            "#!/bin/sh\nprintf '\\036/recovered:/usr/bin\\037'\n",
        );
        assert_eq!(
            cache.resolve(shell.to_str().unwrap()),
            fallback,
            "failed shells have a retry floor"
        );
        cache.0.lock().unwrap().failed_at = Some(Instant::now() - RETRY_FLOOR);
        assert_eq!(
            cache.resolve(shell.to_str().unwrap()),
            "/recovered:/usr/bin"
        );
        std::fs::remove_file(&shell).unwrap();
        assert_eq!(
            cache.resolve(shell.to_str().unwrap()),
            "/recovered:/usr/bin",
            "successful lookup remains cached"
        );
    }

    #[test]
    fn explicit_refresh_bypasses_failure_floor() {
        let directory = tempfile::tempdir().unwrap();
        let shell = directory.path().join("shell");
        let cache = LoginPath(std::sync::Mutex::new(LoginPathState::default()));
        cache.resolve(shell.to_str().unwrap());
        write_shell_fixture(
            &shell,
            "#!/bin/sh\nprintf '\\036/refreshed:/usr/bin\\037'\n",
        );
        cache.invalidate();
        assert_eq!(
            cache.resolve(shell.to_str().unwrap()),
            "/refreshed:/usr/bin"
        );
    }

    #[test]
    fn keeps_exact_path_and_ignores_login_banners() {
        assert_eq!(
            capture_path(
                shell("printf 'welcome\\n\\036/space here/*:/usr/bin\\037'"),
                Duration::from_secs(5)
            ),
            Some("/space here/*:/usr/bin".into())
        );
    }
    #[test]
    fn rejects_unframed_or_failed_output() {
        assert_eq!(
            capture_path(shell("echo banner"), Duration::from_secs(5)),
            None
        );
        assert_eq!(
            capture_path(
                shell("printf '\\036/usr/bin\\037'; exit 1"),
                Duration::from_secs(5)
            ),
            None
        );
    }
    #[test]
    fn times_out_a_shell_with_a_silent_child() {
        assert_eq!(
            capture_path(
                shell("sleep 10; printf '\\036/usr/bin\\037'"),
                Duration::from_millis(30)
            ),
            None
        );
    }
    #[test]
    fn bounds_startup_output_before_accepting_a_framed_path() {
        assert_eq!(
            capture_path(
                shell("head -c 131072 /dev/zero; printf '\\036/usr/bin\\037'"),
                Duration::from_secs(5)
            ),
            None
        );
    }
}
