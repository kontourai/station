//! Windows-only current-user ACL and reparse-point boundary for Station files.
//!
//! `icacls` is deliberately not used: its output is localized and cannot be a
//! fail-closed parser. Paths are separate process arguments, never inserted
//! into the PowerShell source.

#[cfg(windows)]
#[path = "windows_private_acl.rs"]
mod private_acl;

use std::path::Path;
#[cfg(windows)]
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrustKind {
    Directory,
    File,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrustPolicy {
    CurrentUserOnly,
    ExecutionSafe,
}

#[cfg(any(windows, test))]
fn result_is_trusted(stdout: &[u8]) -> bool {
    std::str::from_utf8(stdout)
        .ok()
        .map(str::trim)
        .is_some_and(|value| value == r#"{"trusted":true}"#)
}

/// Base64 implementation kept local so the trust boundary needs no CLI or
/// locale-dependent helper. PowerShell `-EncodedCommand` requires UTF-16LE.
#[cfg(any(windows, test))]
pub fn base64_utf8(value: &str) -> String {
    base64(value.as_bytes())
}

/// `windowsPowerShellProgram` in packages/shared: load only the modules Windows
/// ships. Started from PowerShell 7, this app inherits a module path whose
/// modules Windows PowerShell cannot load. It changes only the child process.
#[cfg(any(windows, test))]
const WINDOWS_MODULES: &str = r"$env:PSModulePath = $PSHOME + '\Modules'";

#[cfg(any(windows, test))]
pub fn encoded_powershell_command(program: &str) -> Vec<String> {
    let utf16le = format!("{WINDOWS_MODULES}; {program}")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect::<Vec<_>>();
    vec![
        "-NoProfile".into(),
        "-NonInteractive".into(),
        "-EncodedCommand".into(),
        base64(&utf16le),
    ]
}

/// Resolve the inbox PowerShell by its protected System32 path. The native
/// process can begin with an arbitrary GUI PATH, so `Command::new("powershell")`
/// would select an attacker-controlled executable before ACL verification.
#[cfg(windows)]
pub(crate) fn powershell_path() -> Result<PathBuf, String> {
    let system_root = std::env::var_os("SystemRoot")
        .or_else(|| std::env::var_os("WINDIR"))
        .unwrap_or_else(|| "C:\\Windows".into());
    let system_root = PathBuf::from(system_root);
    if !system_root.is_absolute() || system_root.to_string_lossy().starts_with("\\\\") {
        return Err("Windows SystemRoot must be a local absolute path".into());
    }
    Ok(system_root
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe"))
}

#[cfg(any(windows, test))]
fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut encoded = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let value = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        encoded.push(char::from(TABLE[((value >> 18) & 0x3f) as usize]));
        encoded.push(char::from(TABLE[((value >> 12) & 0x3f) as usize]));
        encoded.push(if chunk.len() > 1 {
            char::from(TABLE[((value >> 6) & 0x3f) as usize])
        } else {
            '='
        });
        encoded.push(if chunk.len() > 2 {
            char::from(TABLE[(value & 0x3f) as usize])
        } else {
            '='
        });
    }
    encoded
}

#[cfg(any(windows, test))]
const TRUST_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__STATION_TRUST_PAYLOAD__')) | ConvertFrom-Json
function Assert-NoReparse([string]$Path) {
  $full = [IO.Path]::GetFullPath($Path); $root = [IO.Path]::GetPathRoot($full); $current = $root
  $tail = $full.Substring($root.Length).TrimStart([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
  foreach ($part in $tail -split '[\\/]') { if ($part.Length -eq 0) { continue }; $current = Join-Path $current $part; if ((Test-Path -LiteralPath $current) -and (([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) -ne 0)) { throw "Station trust path contains a reparse point: $current" } }
}
function Set-Trust([string]$Path, [bool]$Directory) {
  Assert-NoReparse $Path; $acl = if ($Directory) { [IO.Directory]::GetAccessControl($Path) } else { [IO.File]::GetAccessControl($Path) }
  $acl.SetAccessRuleProtection($true, $false); foreach ($rule in @($acl.Access)) { [void]$acl.RemoveAccessRuleAll($rule) }
  $inheritance = if ($Directory) { [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' } else { [Security.AccessControl.InheritanceFlags]::None }
  $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inheritance, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
  # An owner can change its DACL without WRITE_OWNER. Marking an unchanged
  # owner for persistence would unnecessarily require that additional right.
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { $acl.SetOwner($sid) }
  $acl.AddAccessRule($rule); if ($Directory) { [IO.Directory]::SetAccessControl($Path, $acl) } else { [IO.File]::SetAccessControl($Path, $acl) }
}
function Assert-Trust([string]$Path, [bool]$Directory, [bool]$ExecutionSafe) {
  Assert-NoReparse $Path; $item = Get-Item -LiteralPath $Path -Force; if ($Directory -ne $item.PSIsContainer) { throw "Station trust path kind changed: $Path" }
  $acl = if ($Directory) { [IO.Directory]::GetAccessControl($Path) } else { [IO.File]::GetAccessControl($Path) }; $ownerSid = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value; if ($ExecutionSafe) { $allowedOwners = @($sid.Value, 'S-1-5-18', 'S-1-5-32-544'); if ($allowedOwners -notcontains $ownerSid) { throw "Station executable has an untrusted owner: $Path" }; $writeMask = [Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Modify -bor [Security.AccessControl.FileSystemRights]::FullControl -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership; foreach ($rule in @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))) { if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $allowedOwners -notcontains $rule.IdentityReference.Value -and (($rule.FileSystemRights -band $writeMask) -ne 0)) { throw "Station executable is writable by an unrelated SID: $Path" } }; return }; if (-not $acl.AreAccessRulesProtected -or $ownerSid -ne $sid.Value) { throw "Station trust ACL is not current-user protected: $Path" }
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])); if ($rules.Count -ne 1) { throw "Station trust ACL has unrelated entries: $Path" }; $rule = $rules[0]
  if ($rule.IdentityReference.Value -ne $sid.Value -or $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or (($rule.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -ne [Security.AccessControl.FileSystemRights]::FullControl)) { throw "Station trust ACL permits an unrelated principal: $Path" }
}
$operation = [string]$request.operation; foreach ($target in @($request.targets)) { $directory = [string]$target.kind -eq 'directory'; $executionSafe = [string]$target.policy -eq 'execution-safe'; $path = [string]$target.path; if ($operation -eq 'ensure') { if (-not (Test-Path -LiteralPath $path)) { if (-not $directory) { throw "Station trust file does not exist: $path" }; [void][IO.Directory]::CreateDirectory($path) }; Set-Trust $path $directory } elseif ($operation -eq 'verify') { if (-not (Test-Path -LiteralPath $path)) { throw "Station trust path does not exist: $path" }; Assert-Trust $path $directory $executionSafe } else { throw 'invalid Station trust operation' } }
# Complete the same verification pass before returning from an ensure request.
# Keeping both phases in this process avoids a second PowerShell startup.
if ($operation -eq 'ensure') {
  foreach ($target in @($request.targets)) {
    Assert-Trust ([string]$target.path) ([string]$target.kind -eq 'directory') $false
  }
}
[Console]::Out.Write('{"trusted":true}')
"#;

#[cfg(windows)]
fn invoke(operation: &str, paths: &[(TrustKind, TrustPolicy, &Path)]) -> Result<(), String> {
    use std::process::Command;
    if paths.is_empty() {
        return Err("Windows trust needs a path".into());
    }
    let targets = paths
        .iter()
        .map(|(kind, policy, path)| {
            serde_json::json!({
                "kind": match kind { TrustKind::Directory => "directory", TrustKind::File => "file" },
                "policy": match policy { TrustPolicy::CurrentUserOnly => "current-user-only", TrustPolicy::ExecutionSafe => "execution-safe" },
                "path": path.display().to_string(),
            })
        })
        .collect::<Vec<_>>();
    let payload = serde_json::json!({ "operation": operation, "targets": targets });
    let program = TRUST_SCRIPT.replace(
        "__STATION_TRUST_PAYLOAD__",
        &base64_utf8(&payload.to_string()),
    );
    let mut command = Command::new(powershell_path()?);
    crate::apply_no_window(&mut command);
    command.args(encoded_powershell_command(&program));
    let output = command
        .output()
        .map_err(|error| format!("run Windows ACL verification: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "Windows current-user ACL verification failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    if !result_is_trusted(&output.stdout) {
        return Err("Windows current-user ACL verification returned an invalid result".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn invoke(_operation: &str, _paths: &[(TrustKind, TrustPolicy, &Path)]) -> Result<(), String> {
    Ok(())
}

/// The start of every name that `new_private_folder` gives.
#[cfg(any(windows, test))]
pub(crate) const PRIVATE_FOLDER_NAME: &str = "station-update.";

/// The program that install.ps1 uses for its own working folder.
#[cfg(any(windows, test))]
const PRIVATE_FOLDER_SCRIPT: &str =
    include_str!("../../packages/shared/src/installer/private-folder.ps1");

/// What a command with a short answer says, or nothing when it doesn't end in
/// time: then it is ended.
#[cfg(any(windows, test))]
fn output_within(
    command: &mut std::process::Command,
    limit: std::time::Duration,
) -> std::io::Result<Option<std::process::Output>> {
    use std::process::Stdio;
    let start = std::time::Instant::now();
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    while child.try_wait()?.is_none() {
        if start.elapsed() >= limit {
            child.kill()?;
            child.wait()?;
            return Ok(None);
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    child.wait_with_output().map(Some)
}

/// Without its comments: Windows takes 32,767 letters on a command line, and
/// each one of the program becomes almost three.
#[cfg(any(windows, test))]
fn private_folder_program(parent: &Path) -> String {
    let script = PRIVATE_FOLDER_SCRIPT
        .lines()
        .filter(|line| !line.trim_start().starts_with('#'))
        .collect::<Vec<_>>()
        .join("\n");
    // A test may not write into the real profile, so it names its own.
    #[cfg(test)]
    let script = match std::env::var("STATION_TEST_PROFILE") {
        Ok(profile) => {
            assert_eq!(script.matches("(Get-ProfileOfUser)").count(), 2);
            script.replace("(Get-ProfileOfUser)", &format!("('{profile}')"))
        }
        Err(_) => script,
    };
    format!(
        "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n{script}\ntry {{\n\
         [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)\n\
         $parent = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{}'))\n\
         [Console]::Out.Write((New-PrivateFolder $parent 'update'))\n\
         }} catch {{ [Console]::Out.Write($_.Exception.Message); exit 3 }}\nexit 0",
        base64_utf8(&parent.display().to_string()),
    )
}

/// Makes a folder in `parent`, or else in the user's profile, that programs can
/// be started from: closed from the start, where no other account can put
/// another in its place. Otherwise the sentence for the person.
#[cfg(windows)]
pub(crate) fn new_private_folder(parent: &Path) -> Result<PathBuf, String> {
    let program = private_folder_program(parent);
    let mut command = std::process::Command::new(powershell_path()?);
    crate::apply_no_window(&mut command);
    command.args(encoded_powershell_command(&program));
    let output = output_within(&mut command, std::time::Duration::from_secs(60))
        .map_err(|error| format!("could not make a private folder: {error}"))?
        .ok_or_else(|| {
            format!(
                "Station can't update safely: Windows didn't say within a minute who can change \
                 {}. Nothing was changed. To go on, restart the computer and try again.",
                parent.display()
            )
        })?;
    // The name or the sentence. PowerShell adds markup of its own to stderr.
    let said = String::from_utf8_lossy(&output.stdout);
    if output.status.success() && !said.is_empty() {
        return Ok(PathBuf::from(said.as_ref()));
    }
    let error = String::from_utf8_lossy(&output.stderr);
    let why = if said.is_empty() { error } else { said };
    Err(why.trim().to_string())
}

pub fn ensure(paths: &[(TrustKind, &Path)]) -> Result<(), String> {
    #[cfg(windows)]
    {
        // The writer is a PowerShell child process. A fresh native ACL read
        // can prove that an existing path is already owner-only without
        // changing its DACL or paying for another shell startup. Newly
        // created or altered paths still take the same setter below and its
        // post-write verification; no trust result is cached across calls.
        if private_acl::verify(paths).is_ok() {
            return Ok(());
        }
    }
    let paths = paths
        .iter()
        .map(|(kind, path)| (*kind, TrustPolicy::CurrentUserOnly, *path))
        .collect::<Vec<_>>();
    invoke("ensure", &paths)
}

pub fn verify(paths: &[(TrustKind, &Path)]) -> Result<(), String> {
    #[cfg(windows)]
    {
        private_acl::verify(paths)
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Ok(())
    }
}

/// Whether this file has an owner that this process gives to its own new files.
#[cfg(windows)]
pub fn verify_owner(path: &Path) -> Result<(), String> {
    private_acl::verify_owner(path)
}

pub fn verify_execution_paths(paths: &[(TrustKind, &Path)]) -> Result<(), String> {
    let paths = paths
        .iter()
        .map(|(kind, path)| (*kind, TrustPolicy::ExecutionSafe, *path))
        .collect::<Vec<_>>();
    invoke("verify", &paths)
}

#[cfg(test)]
mod tests {
    use super::{encoded_powershell_command, output_within, result_is_trusted, TRUST_SCRIPT};

    #[test]
    fn the_folder_program_fits_on_a_command_line_with_the_longest_path() {
        let parent = std::path::PathBuf::from("ü".repeat(260));
        let program = super::private_folder_program(&parent);
        let letters: usize = encoded_powershell_command(&program)
            .iter()
            .map(|part| part.len() + 1)
            .sum();
        assert!(letters < 30_000, "{letters}");
    }

    #[test]
    fn a_command_that_hangs_is_ended_and_another_ones_answer_is_whole() {
        use std::process::Command;
        use std::time::{Duration, Instant};
        let (mut says, mut hangs) = if cfg!(windows) {
            let (mut says, mut hangs) = (Command::new("cmd"), Command::new("ping"));
            says.args(["/c", "echo yes"]);
            hangs.args(["-n", "60", "127.0.0.1"]);
            (says, hangs)
        } else {
            let (mut says, mut hangs) = (Command::new("echo"), Command::new("sleep"));
            says.arg("yes");
            hangs.arg("60");
            (says, hangs)
        };
        let said = output_within(&mut says, Duration::from_secs(30))
            .unwrap()
            .unwrap();
        assert!(said.status.success());
        assert_eq!(String::from_utf8(said.stdout).unwrap().trim(), "yes");
        let start = Instant::now();
        assert!(output_within(&mut hangs, Duration::from_millis(200))
            .unwrap()
            .is_none());
        assert!(start.elapsed() < Duration::from_secs(30));
    }

    #[cfg(windows)]
    #[test]
    fn native_private_acl_matches_powershell_and_rechecks_changed_permissions() {
        use super::{ensure, invoke, verify, TrustKind, TrustPolicy};
        use std::os::windows::process::CommandExt;
        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("private");
        let file = directory.join("secret.txt");
        ensure(&[(TrustKind::Directory, &directory)]).unwrap();
        std::fs::write(&file, b"preserved").unwrap();
        ensure(&[(TrustKind::File, &file)]).unwrap();
        let expected = |valid: bool| {
            let paths = [
                (TrustKind::Directory, directory.as_path()),
                (TrustKind::File, file.as_path()),
            ];
            assert_eq!(verify(&paths).is_ok(), valid);
            let targets = paths
                .iter()
                .map(|(kind, path)| (*kind, TrustPolicy::CurrentUserOnly, *path))
                .collect::<Vec<_>>();
            assert_eq!(invoke("verify", &targets).is_ok(), valid);
        };
        expected(true);
        let start = std::time::Instant::now();
        for _ in 0..100 {
            verify(&[(TrustKind::Directory, &directory), (TrustKind::File, &file)]).unwrap();
        }
        println!("100 fresh native ACL checks: {:?}", start.elapsed());
        let encoded = super::base64_utf8(&file.to_string_lossy());
        for mutation in [
            "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),[Security.AccessControl.FileSystemRights]::Read,[Security.AccessControl.AccessControlType]::Allow))",
            "$acl.SetAccessRuleProtection($false,$false)",
            "foreach($r in @($acl.Access)){[void]$acl.RemoveAccessRuleAll($r)}; $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::Modify,[Security.AccessControl.AccessControlType]::Allow))",
            "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::Read,[Security.AccessControl.AccessControlType]::Deny))",
        ] {
            let program = format!("$ErrorActionPreference='Stop'; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{encoded}')); $acl=[IO.File]::GetAccessControl($p); {mutation}; [IO.File]::SetAccessControl($p,$acl)");
            let output = std::process::Command::new(super::powershell_path().unwrap())
                .args(super::encoded_powershell_command(&program)).creation_flags(0x08000000).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            expected(false);
            ensure(&[(TrustKind::File, &file)]).unwrap();
            expected(true);
        }
        assert_eq!(std::fs::read(&file).unwrap(), b"preserved");
        assert!(verify(&[(TrustKind::File, &directory)]).is_err());
        assert!(verify(&[(TrustKind::Directory, &file)]).is_err());
        assert!(verify(&[(TrustKind::File, &directory.join("missing"))]).is_err());
        assert!(verify(&[]).is_err());
        // Junction creation needs no symlink privilege. The real underlying
        // target is trusted; its redirected spelling must still be rejected.
        let junction = temp.path().join("junction");
        let output = std::process::Command::new(super::powershell_path().unwrap())
            .args(["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:STATION_TEST_JUNCTION -Target $env:STATION_TEST_TARGET | Out-Null"])
            .env("STATION_TEST_JUNCTION", &junction).env("STATION_TEST_TARGET", &directory)
            .creation_flags(0x08000000).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(verify(&[(TrustKind::File, &junction.join("secret.txt"))]).is_err());
        let targets = [(
            TrustKind::File,
            TrustPolicy::CurrentUserOnly,
            junction.join("secret.txt"),
        )];
        assert!(invoke("verify", &[(targets[0].0, targets[0].1, &targets[0].2)]).is_err());
        std::fs::remove_dir(&junction).unwrap();
    }

    #[test]
    fn only_accepts_the_structured_acl_verification_result() {
        assert!(result_is_trusted(br#"{"trusted":true}"#));
        assert!(!result_is_trusted(br#"{"trusted":false}"#));
        assert!(!result_is_trusted(b"localized result"));
    }

    #[test]
    fn encoded_program_has_no_post_command_arguments() {
        let args = encoded_powershell_command("Write-Output ok");
        assert_eq!(args.len(), 4);
        assert_eq!(args[2], "-EncodedCommand");
    }

    #[cfg(windows)]
    #[test]
    fn a_powershell_7_module_path_does_not_reach_the_program() {
        let missing = std::env::temp_dir().join("station-no-such-modules");
        let output = std::process::Command::new(super::powershell_path().unwrap())
            .args(encoded_powershell_command(
                "$ErrorActionPreference = 'Stop'; (Get-Acl -LiteralPath $PSHOME).GetType().Name",
            ))
            .env("PSModulePath", missing)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "DirectorySecurity"
        );
    }

    #[test]
    fn execution_trust_checks_inherited_aces() {
        assert!(TRUST_SCRIPT.contains("GetAccessRules($true, $true"));
    }
}
