/**
 * Whose a data folder is, for the installer, which has no native part (the
 * rest of Station asks Windows itself: `station-home-folder.ts`). Asked before
 * a new data folder is made, and before one is deleted.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  holdsStationData,
  isNetworkPath,
  realPath,
} from '../station-home-place.js';
import {
  encodePowerShellCommand,
  runWindowsTrustCommand,
  type WindowsTrustCommandRunner,
} from '../windows-path-trust.js';
import { windowsSystemUtilityPath } from '../windows-system-utility.mjs';
import { fail } from './install.js';

/** `nobody`: the administrators, Windows, or an account unknown here. */
const OWNERS = ['mine', 'nobody', 'someone', 'unsure'] as const;
interface FolderFacts {
  owner: (typeof OWNERS)[number];
  name?: string;
  keepsRights?: boolean;
}

/**
 * The answer is the exit code, which nobody can change on its way here: this
 * number and the owner's place in `OWNERS`, and ten more on a drive that keeps
 * rights. What is written is only a name to show. PowerShell's own failures
 * end with 1.
 */
const ANSWERS = 40;
const KEEPS_RIGHTS = 10;

const PROGRAM = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__PATH__'))
$real = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__REAL__'))
$whose = 'unsure'
$keeps = 0
$name = ''
try {
  $format = (New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($real))).DriveFormat
  if ($format -and @('FAT', 'FAT32', 'exFAT') -notcontains $format) { $keeps = ${KEEPS_RIGHTS} }
} catch { }
try {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $owner = [IO.Directory]::GetAccessControl($path).GetOwner([Security.Principal.SecurityIdentifier])
  $list = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList'
  $nobody = @('S-1-5-18', 'S-1-5-32-544') -contains $owner.Value
  $answer = 'someone'
  if ($owner.Value -eq $me) { $answer = 'mine' }
  # "Everyone", as on a drive that keeps no owners, is nobody's name.
  elseif (-not $nobody -and $owner.Value -ne 'S-1-1-0') {
    try { $name = $owner.Translate([Security.Principal.NTAccount]).Value } catch {
      $cause = $_.Exception; while ($cause.InnerException) { $cause = $cause.InnerException }
      $nobody = $cause -is [Security.Principal.IdentityNotMappedException] -and $owner.Value.StartsWith('S-1-5-21-') -and -not (Test-Path -LiteralPath "$list\$($owner.Value)") -and -not (Test-Path -LiteralPath "$list\$($owner.Value).bak") -and (Get-WmiObject Win32_ComputerSystem).PartOfDomain -eq $false
    }
  }
  if ($nobody) {
    $answer = 'nobody'
    foreach ($key in @(Get-ChildItem -LiteralPath $list)) {
      if (($key.PSChildName -replace '\.bak$', '') -eq $me -or $key.PSChildName -notmatch '^S-1-(5-21|12-1)-') { continue }
      $folder = [string]$key.GetValue('ProfileImagePath')
      if ($folder -and ($real + '\').StartsWith($folder + '\', [StringComparison]::OrdinalIgnoreCase)) { $answer = 'someone'; $name = Split-Path -Leaf $folder }
    }
  }
  $whose = $answer
} catch { }
[Console]::Out.Write($name)
exit (${ANSWERS} + $keeps + [Array]::IndexOf(@('${OWNERS.join("','")}'), $whose))
`;

/** Anything but a clear answer is `unsure`. */
export function askWindowsFolder(
  path: string,
  real: string,
  run: WindowsTrustCommandRunner = runWindowsTrustCommand,
): FolderFacts {
  const base64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
  try {
    const result = run(windowsSystemUtilityPath('powershell'), [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      encodePowerShellCommand(
        PROGRAM.replace('__PATH__', base64(path)).replace(
          '__REAL__',
          base64(real),
        ),
      ),
    ]);
    const answer = (result.status ?? 0) - ANSWERS;
    const owner = OWNERS[answer % KEEPS_RIGHTS];
    const given = answer >= 0 && answer < 2 * KEEPS_RIGHTS;
    if (!result.error && given && owner)
      return {
        owner,
        // Only shown: without what could steer a terminal.
        ...(owner === 'someone' && result.stdout
          ? { name: result.stdout.replace(/\p{C}/gu, '').slice(0, 200) }
          : {}),
        keepsRights: answer >= KEEPS_RIGHTS,
      };
  } catch {
    // Not an answer.
  }
  return { owner: 'unsure' };
}

const whose = (home: string, name: string | undefined) =>
  name
    ? `the data folder ${home} belongs to ${name}`
    : `Station can't tell whose folder ${home} is`;

/**
 * Before a data folder is made or marked: Station wouldn't start in a new one
 * that is somebody else's, on a network drive or on one without rights. One
 * with Station data is used as before.
 */
export function assertPlaceForNewHome(home: string): void {
  if (process.platform !== 'win32' || holdsStationData(home)) return;
  const own = 'Nothing was changed. Set STATION_HOME to a folder of your own';
  const real = realPath(home);
  if (!real) fail(`Station can't tell where ${home} lies. ${own}`);
  if (isNetworkPath(real))
    fail(
      `Station's data folder can't be on a network drive: ${home}. ${own} on this computer`,
    );
  // The folder itself, or the one around it that it is made in.
  let there = home;
  while (!existsSync(there) && dirname(there) !== there) there = dirname(there);
  const { owner, name, keepsRights } = askWindowsFolder(there, real);
  if (!keepsRights)
    fail(`Station can't keep its data private on this drive: ${home}. ${own}`);
  // What is around it may be anybody's; the folder itself will be ours.
  if (there === home && owner !== 'mine' && owner !== 'nobody')
    fail(`${whose(home, name)}. ${own}`);
}

/**
 * Before the data is deleted: only what Windows says is this person's, or
 * nobody's here. Ask the answer again right before that.
 */
export function admitDataRemoval(home: string): () => void {
  const look = () => {
    if (process.platform === 'win32') {
      const real = realPath(home);
      const { owner, name } = askWindowsFolder(home, real ?? '');
      const ours =
        real &&
        (owner === 'mine' || (owner === 'nobody' && !isNetworkPath(real)));
      if (!ours)
        fail(
          `${whose(home, name)}, so your data was not deleted. If it's yours, delete it yourself, and uninstall without -PurgeData`,
        );
    }
    const { dev, ino, birthtimeNs } = statSync(home, { bigint: true });
    return `${dev}:${ino}:${birthtimeNs}`;
  };
  const before = look();
  return () => {
    if (look() !== before)
      fail(
        `${home} was replaced by another folder meanwhile, so it was not deleted`,
      );
  };
}
