# A folder that programs can be started from: closed to every other account, in
# a place where nobody else can put another in its stead. install.ps1 embeds
# this file (scripts/install-script-generated.mjs), and the desktop app runs it
# for its updates (src-desktop/src/windows_path_trust.rs).

# Windows PowerShell 5.1 reads ACLs through .NET Framework; PowerShell 7's
# .NET has them only as extension methods.
function Get-FolderRights([string]$Path) {
  $info = New-Object IO.DirectoryInfo $Path
  if ($PSVersionTable.PSVersion.Major -lt 6) { return $info.GetAccessControl() }
  Add-Type -AssemblyName System.IO.FileSystem.AccessControl
  return [IO.FileSystemAclExtensions]::GetAccessControl($info)
}

# The other account that these rights let move what lies in the folder, or give
# itself the right to; with $Itself also when it may delete or rename the
# folder. To create something beside it does no harm. Nothing when there is none.
function Find-OtherAccount($Rights, [bool]$Itself) {
  $trusted = @(
    [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    'S-1-5-18'     # Windows
    'S-1-5-32-544' # the administrators
    'S-1-3-0'      # whoever creates something there, and
    'S-1-3-4'      # whoever owns it
    'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464' # Windows' setup
  )
  $owner = $Rights.GetOwner([Security.Principal.SecurityIdentifier])
  if ($trusted -notcontains $owner.Value) { return @{ Account = $owner; Owns = $true; FromAbove = $false } }
  # To delete what is inside, change rights, take over, or all at once.
  $moving = 0x100C0040
  if ($Itself) { $moving = $moving -bor 0x10000 }
  foreach ($rule in $Rights.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
        $trusted -notcontains $rule.IdentityReference.Value -and
        # Apps from the Microsoft Store run as this user.
        -not $rule.IdentityReference.Value.StartsWith('S-1-15-') -and
        ([int]$rule.FileSystemRights -band $moving) -ne 0) {
      return @{ Account = $rule.IdentityReference; Owns = $false; FromAbove = $rule.IsInherited }
    }
  }
}

# Where $Path really lies, without any link on the way: whoever can replace a
# link leads elsewhere, whatever the rights are at the place it leads to now.
function Get-RealPlace([string]$Path) {
  $full = [IO.Path]::GetFullPath($Path)
  for ($links = 0; $links -lt 100; $links++) {
    $real = [IO.Path]::GetPathRoot($full)
    $names = @($full.Substring($real.Length).Split('\') | Where-Object { $_ })
    $next = $null
    for ($i = 0; $i -lt $names.Count; $i++) {
      $folder = [IO.Path]::Combine($real, $names[$i])
      if (([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        $target = @((Get-Item -LiteralPath $folder -Force).Target | Where-Object { $_ })
        if ($target.Count -eq 0) { throw "$folder leads elsewhere, but not where to" }
        $next = [IO.Path]::Combine($real, [string]$target[0])
        for ($i++; $i -lt $names.Count; $i++) { $next = [IO.Path]::Combine($next, $names[$i]) }
        break
      }
      $real = $folder
    }
    if (-not $next) { return $real }
    $full = [IO.Path]::GetFullPath($next)
  }
  throw "$Path goes through too many links"
}

# The first folder, from where $Path really lies up to the drive, that lets
# others put something else in its place; nothing when there is none. An entry
# that came from above is named where it comes from, because it can only be
# removed there.
function Find-ChangeableFolder([string]$Path) {
  $folder = Get-RealPlace $Path
  # Inside the user's profile, what is around the profile doesn't matter:
  # Windows keeps files in there open for as long as the user is signed in, and
  # moves no folder with an open file in it.
  $userProfile = [string](Get-ProfileOfUser)
  if ($userProfile) { $userProfile = (Get-RealPlace $userProfile).TrimEnd('\') }
  $inside = $userProfile -and ($folder + '\').StartsWith($userProfile + '\', [StringComparison]::OrdinalIgnoreCase)
  $found = $null
  while ($folder) {
    if ($inside -and $userProfile.StartsWith($folder.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { break }
    $above = [IO.Path]::GetDirectoryName($folder)
    # A drive itself can't be deleted or renamed.
    $other = Find-OtherAccount (Get-FolderRights $folder) ([bool]$above)
    if ($other -and -not $other.FromAbove) { return $folder }
    if ($other -and -not $found) { $found = $folder }
    $folder = $above
  }
  return $found
}

# Who can change such a folder, and what to do about it, in steps that need no
# knowledge of Windows. AppData is hidden, so its address has to be pasted.
function Get-WayOut([string]$Folder) {
  try { $other = Find-OtherAccount (Get-FolderRights $Folder) ([bool][IO.Path]::GetDirectoryName($Folder)) } catch { $other = $null }
  if (-not $other) { return "the drive of $Folder can't keep other accounts out. Nothing was changed. To fix it, move that folder to a drive that can, such as C:, then try again." }
  try { $name = $other.Account.Translate([Security.Principal.NTAccount]).Value }
  catch { $name = "$($other.Account.Value) (an account that is gone)" }
  $what = "$name can change"
  $steps = "Properties, then Security, then Edit.`n3. Choose $name, then Remove, then OK."
  if ($other.Owns) {
    $what = "$name owns"
    $steps = "Properties, then Security, then Advanced.`n3. Next to Owner choose Change, type your Windows user name, then choose OK twice."
  } elseif ($other.FromAbove) {
    $steps = "Properties, then Security, then Advanced.`n3. Choose Disable inheritance, then Convert.`n4. Choose $name, then Remove, then OK."
  }
  return "$what $Folder. Nothing was changed. To fix it, then try again:`n1. Open File Explorer, paste $Folder into the address bar and press Enter.`n2. Right-click an empty spot and choose $steps"
}

# Where this user's profile lies by Windows' own list, whatever USERPROFILE
# says; empty when it isn't there.
function Get-ProfileOfUser {
  try {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    return [string](Get-ItemProperty -LiteralPath "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$sid").ProfileImagePath
  } catch {
    return ''
  }
}

# True when the folder is this user's and lets in $Sids alone, each with full
# control, whatever is around it. Anything else, or anything that cannot be
# read, is false.
function Test-OnlyFor([string]$Path, [string[]]$Sids) {
  try {
    $acl = Get-FolderRights $Path
    if (-not $acl.AreAccessRulesProtected) { return $false }
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return $false }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($rules.Count -ne $Sids.Count) { return $false }
    $full = [Security.AccessControl.FileSystemRights]::FullControl
    foreach ($rule in $rules) {
      if ($Sids -notcontains $rule.IdentityReference.Value -or
          $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
          ($rule.FileSystemRights -band $full) -ne $full) { return $false }
    }
    return $true
  } catch {
    return $false
  }
}

# The DACL the installer core gives the install root: for this user alone
# (windows-path-trust.ts's current-user-only rule).
function Test-RestrictedToUser([string]$Path) {
  return Test-OnlyFor $Path @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
}

# Makes the folder closed, not open first and closed afterwards. Where $Parent
# isn't safe, the user's profile itself can be: an entry of an old program on
# the app data doesn't stop Station then. The same check decides about both, and
# the sentence is about the profile, because one step there is enough.
function New-PrivateFolder([string]$Parent, [string]$Action = 'install') {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $name = 'station-install.'
  $sids = @($me.Value)
  if ($Action -eq 'update') {
    # A setup program can go on as Windows itself or, once somebody confirmed
    # it, as an administrator.
    $name = 'station-update.'
    $sids += 'S-1-5-18', 'S-1-5-32-544'
  }
  foreach ($place in @($Parent, (Get-ProfileOfUser))) {
    if (-not $place) { continue }
    try {
      $place = Get-RealPlace $place
      $changeable = Find-ChangeableFolder $place
    } catch {
      $refusal = "it couldn't check who can change $place. Nothing was changed. Restart the computer and try again. If that doesn't help, ask whoever looks after this computer to check that folder. Windows said: $($_.Exception.Message)"
      continue
    }
    if (-not $changeable) {
      try {
        # Short: Windows starts no program whose path has 260 letters.
        $path = Join-Path $place ($name + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetOwner($me)
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($sid in $sids) {
          $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $sid), 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
        }
        if ($PSVersionTable.PSVersion.Major -ge 6) {
          Add-Type -AssemblyName System.IO.FileSystem.AccessControl
          [void][IO.FileSystemAclExtensions]::Create((New-Object IO.DirectoryInfo $path), $acl)
        } else {
          [void][IO.Directory]::CreateDirectory($path, $acl)
        }
        if (Test-OnlyFor $path $sids) { return $path }
        # As on a drive without access rights.
        [IO.Directory]::Delete($path)
        $changeable = $place
      } catch {
        $refusal = "it couldn't make a folder in $place. Nothing was changed. Restart the computer and try again. Windows said: $($_.Exception.Message)"
        continue
      }
    }
    $refusal = Get-WayOut $changeable
  }
  throw "Station can't $Action safely: $refusal"
}
