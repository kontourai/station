import { randomUUID } from 'node:crypto';
import {
  closeSync,
  type Dirent,
  existsSync,
  readdirSync,
  rmdirSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import {
  basename,
  dirname,
  join,
  parse,
  resolve,
  toNamespacedPath,
} from 'node:path';
import {
  dataFolderEntrySeen,
  windowsGoesThroughDataFolder,
} from './data-folder-wait.js';
import { fsyncDirectorySync } from './fs-windows-compat.js';
import {
  assertWindowsPathsTrusted,
  runWindowsTrustCommand,
} from './windows-path-trust.js';

type Koffi = typeof import('koffi');
type NativeFunction = ReturnType<ReturnType<Koffi['load']>['func']>;
type FileOperation = 'read' | 'continuity' | 'append' | 'create' | 'log';

const fileAccess = {
  read: 0x80060000,
  continuity: 0x800e0000, // GENERIC_READ | READ_CONTROL | WRITE_DAC | WRITE_OWNER
  log: 0x80060004,
  create: 0xc0070000,
  append: 0xc0060000,
} satisfies Record<FileOperation, number>;

let native:
  | { koffi: Koffi; functions: Record<string, NativeFunction>; sid: Buffer }
  | undefined;

function api() {
  if (native) return native;
  if (
    process.platform !== 'win32' ||
    (process.arch !== 'x64' && process.arch !== 'arm64')
  ) {
    throw new Error('Windows private files require 64-bit Windows');
  }
  const koffi = createRequire(import.meta.url)('koffi') as Koffi;
  const kernel = koffi.load('kernel32.dll');
  const security = koffi.load('advapi32.dll');
  const runtime = koffi.load(null);
  const network = koffi.load('netapi32.dll');
  const functions: Record<string, NativeFunction> = {
    uv_get_osfhandle: runtime.func('intptr_t uv_get_osfhandle(int fd)'),
    GetFinalPathNameByHandleW: kernel.func(
      'uint32_t __stdcall GetFinalPathNameByHandleW(intptr_t handle, _Out_ uint8_t *path, uint32_t length, uint32_t flags)',
    ),
    GetLongPathNameW: kernel.func(
      'uint32_t __stdcall GetLongPathNameW(const char16_t *path, _Out_ uint8_t *long, uint32_t length)',
    ),
    uv_open_osfhandle: runtime.func('int uv_open_osfhandle(intptr_t handle)'),
    GetDriveTypeW: kernel.func(
      'uint32_t __stdcall GetDriveTypeW(const char16_t *root)',
    ),
    CreateDirectoryW: kernel.func(
      'int __stdcall CreateDirectoryW(const char16_t *path, const void *security)',
    ),
    CreateFileW: kernel.func(
      'intptr_t __stdcall CreateFileW(const char16_t *path, uint32_t access, uint32_t share, const void *security, uint32_t disposition, uint32_t flags, intptr_t templateFile)',
    ),
    CloseHandle: kernel.func('int __stdcall CloseHandle(intptr_t handle)'),
    GetCurrentProcess: kernel.func('intptr_t __stdcall GetCurrentProcess()'),
    GetLastError: kernel.func('uint32_t __stdcall GetLastError()'),
    LocalFree: kernel.func('intptr_t __stdcall LocalFree(void *memory)'),
    GetFileAttributesW: kernel.func(
      'uint32_t __stdcall GetFileAttributesW(const char16_t *path)',
    ),
    GetFileInformationByHandle: kernel.func(
      'int __stdcall GetFileInformationByHandle(intptr_t handle, _Out_ uint8_t *information)',
    ),
    SetFileInformationByHandle: kernel.func(
      'int __stdcall SetFileInformationByHandle(intptr_t handle, uint32_t kind, const void *information, uint32_t size)',
    ),
    OpenProcessToken: security.func(
      'int __stdcall OpenProcessToken(intptr_t process, uint32_t access, _Out_ intptr_t *token)',
    ),
    GetTokenInformation: security.func(
      'int __stdcall GetTokenInformation(intptr_t token, uint32_t kind, _Out_ uint8_t *information, uint32_t size, _Out_ uint32_t *needed)',
    ),
    IsWellKnownSid: security.func(
      'int __stdcall IsWellKnownSid(const void *sid, int kind)',
    ),
    GetLengthSid: security.func(
      'uint32_t __stdcall GetLengthSid(const void *sid)',
    ),
    GetFileSecurityW: security.func(
      'int __stdcall GetFileSecurityW(const char16_t *path, uint32_t information, _Out_ uint8_t *descriptor, uint32_t length, _Out_ uint32_t *needed)',
    ),
    SetFileSecurityW: security.func(
      'int __stdcall SetFileSecurityW(const char16_t *path, uint32_t information, const uint8_t *descriptor)',
    ),
    LookupAccountSidW: security.func(
      'int __stdcall LookupAccountSidW(const void *system, const void *sid, _Out_ uint8_t *name, _Inout_ uint32_t *nameLength, _Out_ uint8_t *domain, _Inout_ uint32_t *domainLength, _Out_ uint32_t *use)',
    ),
    RegOpenKeyExW: security.func(
      'long __stdcall RegOpenKeyExW(intptr_t key, const char16_t *path, uint32_t options, uint32_t access, _Out_ intptr_t *opened)',
    ),
    RegCloseKey: security.func('long __stdcall RegCloseKey(intptr_t key)'),
    RegEnumKeyExW: security.func(
      'long __stdcall RegEnumKeyExW(intptr_t key, uint32_t index, _Out_ uint8_t *name, _Inout_ uint32_t *length, void *reserved, void *type, void *typeLength, void *written)',
    ),
    RegGetValueW: security.func(
      'long __stdcall RegGetValueW(intptr_t key, const char16_t *path, const char16_t *name, uint32_t flags, void *type, _Out_ uint8_t *data, _Inout_ uint32_t *size)',
    ),
    NetGetJoinInformation: network.func(
      'uint32_t __stdcall NetGetJoinInformation(const void *server, _Out_ void **name, _Out_ uint32_t *status)',
    ),
    NetApiBufferFree: network.func(
      'uint32_t __stdcall NetApiBufferFree(void *buffer)',
    ),
    EqualSid: security.func(
      'int __stdcall EqualSid(const void *first, const void *second)',
    ),
    GetSecurityInfo: security.func(
      'uint32_t __stdcall GetSecurityInfo(intptr_t handle, uint32_t kind, uint32_t requested, _Out_ void **owner, void *group, _Out_ void **dacl, void *sacl, _Out_ void **descriptor)',
    ),
    GetVolumeInformationByHandleW: kernel.func(
      'int __stdcall GetVolumeInformationByHandleW(intptr_t handle, void *name, uint32_t nameSize, void *serial, void *longest, _Out_ uint32_t *flags, void *system, uint32_t systemSize)',
    ),
    SetNamedSecurityInfoW: security.func(
      'uint32_t __stdcall SetNamedSecurityInfoW(str16 path, uint32_t kind, uint32_t requested, const void *owner, const void *group, const void *dacl, const void *sacl)',
    ),
    SetSecurityInfo: security.func(
      'uint32_t __stdcall SetSecurityInfo(intptr_t handle, uint32_t kind, uint32_t requested, const void *owner, const void *group, const void *dacl, const void *sacl)',
    ),
    GetSecurityDescriptorControl: security.func(
      'int __stdcall GetSecurityDescriptorControl(const void *descriptor, _Out_ uint16_t *control, _Out_ uint32_t *revision)',
    ),
    GetAclInformation: security.func(
      'int __stdcall GetAclInformation(const void *acl, _Out_ uint8_t *information, uint32_t size, uint32_t kind)',
    ),
    GetAce: security.func(
      'int __stdcall GetAce(const void *acl, uint32_t index, _Out_ void **ace)',
    ),
    InitializeSecurityDescriptor: security.func(
      'int __stdcall InitializeSecurityDescriptor(_Out_ uint8_t *descriptor, uint32_t revision)',
    ),
    SetSecurityDescriptorOwner: security.func(
      'int __stdcall SetSecurityDescriptorOwner(uint8_t *descriptor, const void *owner, int defaulted)',
    ),
    SetSecurityDescriptorDacl: security.func(
      'int __stdcall SetSecurityDescriptorDacl(uint8_t *descriptor, int present, const void *acl, int defaulted)',
    ),
    SetSecurityDescriptorControl: security.func(
      'int __stdcall SetSecurityDescriptorControl(uint8_t *descriptor, uint16_t interest, uint16_t control)',
    ),
    InitializeAcl: security.func(
      'int __stdcall InitializeAcl(_Out_ uint8_t *acl, uint32_t size, uint32_t revision)',
    ),
    AddAccessAllowedAceEx: security.func(
      'int __stdcall AddAccessAllowedAceEx(uint8_t *acl, uint32_t revision, uint32_t flags, uint32_t mask, const void *sid)',
    ),
    ReadFile: kernel.func(
      'int __stdcall ReadFile(intptr_t handle, _Out_ uint8_t *buffer, uint32_t size, _Out_ uint32_t *read, void *overlapped)',
    ),
    WriteFile: kernel.func(
      'int __stdcall WriteFile(intptr_t handle, const uint8_t *buffer, uint32_t size, _Out_ uint32_t *written, void *overlapped)',
    ),
    SetFilePointerEx: kernel.func(
      'int __stdcall SetFilePointerEx(intptr_t handle, int64_t distance, void *position, uint32_t method)',
    ),
    SetEndOfFile: kernel.func('int __stdcall SetEndOfFile(intptr_t handle)'),
    FlushFileBuffers: kernel.func(
      'int __stdcall FlushFileBuffers(intptr_t handle)',
    ),
  };
  const token = [0];
  if (!functions.OpenProcessToken(functions.GetCurrentProcess(), 8, token))
    throw new Error(`Windows token open failed: ${functions.GetLastError()}`);
  let sid: Buffer;
  try {
    const needed = [0];
    functions.GetTokenInformation(token[0], 1, null, 0, needed);
    const user = Buffer.alloc(needed[0]);
    if (!functions.GetTokenInformation(token[0], 1, user, user.length, needed))
      throw new Error(`Windows token read failed: ${functions.GetLastError()}`);
    const pointer = koffi.decode(user, 'void *');
    sid = Buffer.from(
      koffi.decode(
        pointer,
        'uint8_t',
        functions.GetLengthSid(pointer) as number,
      ),
    );
  } finally {
    functions.CloseHandle(token[0]);
  }
  native = { koffi, functions, sid };
  return native;
}

/**
 * A path as every call here hands it to Windows, and as Node does for its own:
 * without the `\\?\` in front, Windows takes about 260 characters and says of a
 * longer one that it isn't there. Comparisons and messages keep the plain path.
 */
const forWindows = (path: string): string => toNamespacedPath(resolve(path));

/** The plain path again: with a drive letter, or `\\server` for a network. */
const plainPath = (path: string): string =>
  path.replace(/^\\\\\?\\(UNC(?=\\))?/i, (_all, network) =>
    network ? '\\' : '',
  );

function assertNoReparse(file: string): void {
  const { functions } = api();
  const full = resolve(file);
  const root = parse(full).root;
  const paths: string[] = [];
  for (let current = full; current !== root; current = dirname(current)) {
    paths.push(current);
  }
  for (const current of paths.reverse()) {
    const attributes =
      (functions.GetFileAttributesW(forWindows(current)) as number) >>> 0;
    if (attributes === 0xffffffff) {
      const error = functions.GetLastError() as number;
      if (current === full && error === 2) continue;
      throw new Error(`Windows private file attributes failed: ${error}`);
    }
    if ((attributes & 0x400) !== 0)
      throw new Error('Windows private file path contains a reparse point');
  }
}

// An elevated Windows process can have BUILTIN\Administrators as its
// TokenOwner even though the file inherits only the user's full-control ACE.
// Compare the actual process default, never just administrator membership.
function isDefaultAdminOwner(owner: unknown): boolean {
  const { functions, koffi } = api();
  if (!functions.IsWellKnownSid(owner, 26 /* WinBuiltinAdministratorsSid */))
    return false;
  const token = [0];
  if (!functions.OpenProcessToken(functions.GetCurrentProcess(), 8, token))
    return false;
  try {
    const needed = [0];
    const info = Buffer.alloc(8 + 68); // TOKEN_OWNER pointer + SECURITY_MAX_SID_SIZE
    return Boolean(
      functions.GetTokenInformation(
        token[0],
        4 /* TokenOwner */,
        info,
        info.length,
        needed,
      ) && functions.EqualSid(owner, koffi.decode(info, 'void *')),
    );
  } finally {
    functions.CloseHandle(token[0]);
  }
}

export class WindowsJournalOwnerError extends Error {
  constructor(file: string) {
    super(
      `Station can't record starts and stops in ${file}. Another Windows account or the Administrators group owns it. Rename the file, then try again.`,
    );
    this.name = 'WindowsJournalOwnerError';
  }
}

function assertPrivateHandle(
  handle: number,
  policy:
    | 'protected'
    | 'inheritable'
    | 'allow-inherited'
    | 'continuity' = 'protected',
  journal?: string,
): boolean {
  const requireInheritance = policy === 'inheritable';
  const requireProtected = policy === 'protected' || requireInheritance;
  const { koffi, functions, sid } = api();
  const owner = [null];
  const dacl = [null];
  const security = [null];
  const status = functions.GetSecurityInfo(
    handle,
    1,
    5,
    owner,
    null,
    dacl,
    null,
    security,
  );
  if (status !== 0)
    throw new Error(`Windows private file security read failed: ${status}`);
  try {
    const control = [0];
    const revision = [0];
    const information = Buffer.alloc(12);
    const ace = [null];
    if (
      !functions.GetSecurityDescriptorControl(security[0], control, revision) ||
      (requireProtected && (control[0] & 0x1000) === 0) ||
      !dacl[0] ||
      !functions.GetAclInformation(
        dacl[0],
        information,
        information.length,
        2,
      ) ||
      information.readUInt32LE(0) !== 1 ||
      !functions.GetAce(dacl[0], 0, ace)
    ) {
      throw new Error('Windows private file is not current-user protected');
    }
    const header = Buffer.from(koffi.decode(ace[0], 'uint8_t', 8));
    const bytes = Buffer.from(
      koffi.decode(ace[0], 'uint8_t', header.readUInt16LE(2)),
    );
    if (
      header[0] !== 0 ||
      // SQLite creates its own sidecars. The only ACE must cover this
      // directory, child directories and files, without propagation limits.
      (requireInheritance && (header[1] & 0x0f) !== 3) ||
      (header.readUInt32LE(4) & 0x1f01ff) !== 0x1f01ff ||
      !functions.EqualSid(bytes.subarray(8), sid)
    ) {
      throw new Error('Windows private file permits unrelated access');
    }
    const protectedDacl = (control[0] & 0x1000) !== 0;
    if (!functions.EqualSid(owner[0], sid)) {
      if (journal) throw new WindowsJournalOwnerError(journal);
      if (
        policy !== 'continuity' ||
        protectedDacl ||
        (header[1] & ~0x10) !== 0 ||
        !isDefaultAdminOwner(owner[0])
      )
        throw new Error('Windows private file is not current-user owned');
    }
    return protectedDacl;
  } finally {
    functions.LocalFree(security[0]);
  }
}

/**
 * S-1-15-…: a packaged app or one of its capabilities. No account: such an
 * entry only lets an app in that its user may open the folder with anyway.
 * Windows puts one on ordinary profile folders.
 */
function isAppIdentity(sid: Buffer): boolean {
  return sid.readUIntBE(2, 6) === 15;
}

/**
 * Takes everybody else out of a file or directory from before, and out of what
 * took its rights from it. In this process and at once, so for a small directory:
 * Windows goes through all that is inside. A file with rights of its own keeps
 * them, and so does what a real other account owns. Throws when Windows
 * refuses, or when the path itself belongs to such an account.
 *
 * `takeOwnership`: it belongs to another account, which could open it again at
 * any time, such as one from before Windows was installed anew. Only where
 * this account may do so; otherwise the list alone.
 */
export function closeWindowsPath(
  path: string,
  kind: 'file' | 'directory',
  takeOwnership = false,
  {
    nobodyElse = false,
  }: {
    /** All that is inside has just been looked at, and no other account's. */
    nobodyElse?: boolean;
  } = {},
): void {
  assertMayChange(path);
  const kept = kind === 'directory' && !nobodyElse ? keepOthersLists(path) : [];
  if (kind === 'directory') windowsGoesThroughDataFolder();
  const { functions, sid } = api();
  const { acl } = privateAttributes(kind === 'directory');
  const change = (owner: boolean) =>
    functions.SetNamedSecurityInfoW(
      forWindows(path),
      1,
      // The list, and none from the folder above; 1 is the owner.
      owner ? 0x80000005 : 0x80000004,
      owner ? sid : null,
      null,
      acl,
      null,
    );
  let status = change(takeOwnership);
  if (status !== 0 && takeOwnership) status = change(false);
  putBack(kept);
  if (status !== 0)
    throw new Error(`Windows private ${kind} change failed: ${status}`);
}

/**
 * Makes a file or directory this account's own and leaves its list as it is.
 * False when Windows doesn't allow that.
 */
export function takeWindowsOwnership(path: string): boolean {
  assertMayChange(path);
  const { functions, sid } = api();
  return (
    functions.SetNamedSecurityInfoW(
      forWindows(path),
      1,
      1 /* the owner alone */,
      sid,
      null,
      null,
      null,
    ) === 0
  );
}

export interface WindowsPathAccess {
  /** An account other than the user, the system and the administrators gets in. */
  others: boolean;
  /** Nothing is passed down to it from the folder above. */
  ownList: boolean;
  /** Belongs to somebody else, who can always change who gets in. */
  foreignOwner: boolean;
  owner: WindowsOwner;
}

/**
 * Whose a file or directory is, as far as Station's rule for changing it goes:
 *
 * - `mine`: this account's.
 * - `system`: the administrators' or Windows' own, as when Station once ran as
 *   administrator. Not in another person's profile folder.
 * - `gone`: an account that Windows answers it doesn't know, as after a new
 *   installation or from another computer.
 * - `someone`: a real other account. Also when there is no clear answer, such
 *   as for a company account while its network is away: no answer is not a no.
 *
 * What belongs to `someone` is never changed here ({@link assertMayChange}).
 */
export type WindowsOwner =
  | { kind: 'mine' | 'system' | 'gone' }
  | { kind: 'someone'; name?: string };

export class WindowsOwnedBySomeoneError extends Error {
  readonly code = 'STATION_OWNED_BY_SOMEONE';
  constructor(
    readonly path: string,
    readonly account?: string,
  ) {
    super(
      `${path} belongs to ${account ?? 'another account'}. Station changed nothing there.`,
    );
    this.name = 'WindowsOwnedBySomeoneError';
  }
}

/** The folder around it is closed, and what is another account's has changed. */
export class WindowsOthersChangedError extends Error {
  constructor(readonly path: string) {
    super(
      `Windows changed who may open ${path}, which belongs to another account`,
    );
    this.name = 'WindowsOthersChangedError';
  }
}

const PROFILES = 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList';
const LOCAL_MACHINE = -2147483646; // HKEY_LOCAL_MACHINE, sign-extended
const knownAccounts = new Map<string, WindowsOwner>();
let profiles: readonly (readonly [string, string])[] | undefined;

/** An account's number, which every Windows tool takes as `*S-1-…`. */
function accountNumber(sid: Buffer): string {
  const parts = Array.from({ length: sid[1] }, (_, index) =>
    sid.readUInt32LE(8 + 4 * index),
  );
  return `S-${sid[0]}-${sid.readUIntBE(2, 6)}-${parts.join('-')}`;
}

export const windowsAccountNumber = (): string => accountNumber(api().sid);

/** The profile folders of the people who have signed in to this computer. */
function profileFolders(): readonly (readonly [string, string])[] {
  if (profiles) return profiles;
  const { functions } = api();
  const found: [string, string][] = [];
  const key = [0];
  const opened = functions.RegOpenKeyExW(
    LOCAL_MACHINE,
    PROFILES,
    0,
    0x20119, // KEY_READ, the 64-bit view
    key,
  );
  if (opened !== 0) throw new Error(`Windows profile list failed: ${opened}`);
  try {
    for (let index = 0; ; index += 1) {
      const name = Buffer.alloc(512);
      const length = [255];
      const code = functions.RegEnumKeyExW(
        ...[key[0], index, name, length, null, null, null, null],
      );
      if (code === 259 /* no more */) break;
      if (code !== 0) throw new Error(`Windows profile list failed: ${code}`);
      const account = name.toString('utf16le', 0, length[0] * 2);
      const folder = Buffer.alloc(2_048);
      const size = [folder.length];
      const read = functions.RegGetValueW(
        ...[key[0], account, 'ProfileImagePath', 2, null, folder, size],
      );
      // `.bak`: Windows keeps one it couldn't load under that name, beside the
      // ordinary one, and it can name another folder.
      found.push([
        account.replace(/\.bak$/i, ''),
        read === 0 ? folder.toString('utf16le', 0, size[0] - 2) : '',
      ]);
    }
  } finally {
    functions.RegCloseKey(key[0]);
  }
  profiles = found;
  return found;
}

/** Whether an unknown account may be one of a network that doesn't answer. */
function mayBeOfANetwork(number: string): boolean {
  if (!number.startsWith('S-1-5-21-')) return true;
  const { functions } = api();
  const name = [null];
  const status = [0];
  if (functions.NetGetJoinInformation(null, name, status) !== 0) return true;
  if (name[0]) functions.NetApiBufferFree(name[0]);
  // Only a clear no counts: on its own, or in a workgroup.
  return status[0] !== 1 && status[0] !== 2;
}

function lookUpAccount(sid: Buffer): WindowsOwner {
  const { functions } = api();
  const number = accountNumber(sid);
  const name = Buffer.alloc(1_024);
  const domain = Buffer.alloc(1_024);
  const nameLength = [512];
  const domainLength = [512];
  if (
    functions.LookupAccountSidW(
      ...[null, sid, name, nameLength, domain, domainLength, [0]],
    )
  ) {
    const account = name.toString('utf16le', 0, nameLength[0] * 2);
    const place = domain.toString('utf16le', 0, domainLength[0] * 2);
    return {
      kind: 'someone',
      name: place ? `${place}\\${account}` : account,
    };
  }
  // ERROR_NONE_MAPPED; everything else is no answer.
  if (functions.GetLastError() !== 1332) return { kind: 'someone' };
  const profile = profileFolders().find(([account]) => account === number);
  if (profile)
    return {
      kind: 'someone',
      ...(profile[1] ? { name: basename(profile[1]) } : {}),
    };
  return mayBeOfANetwork(number) ? { kind: 'someone' } : { kind: 'gone' };
}

/**
 * Whether what is open here lies where nothing may be taken over, whoever
 * Windows names: in another person's profile, or on another computer, whose
 * accounts and administrators this one doesn't know. Asked of the handle: a
 * short name (`BOB~1`) or a drive that stands for a folder (`subst`) would hide
 * it in the path.
 */
function placeOfSomeone(handle: number): WindowsOwner | undefined {
  const own = windowsAccountNumber();
  const real = `${driveLetterPath(handle)}\\`.toLowerCase();
  if (real.startsWith('\\\\')) return { kind: 'someone' };
  for (const [account, folder] of profileFolders()) {
    // Only people: Windows' own services have profiles too.
    if (account === own || !/^S-1-(5-21|12-1)-/.test(account) || !folder)
      continue;
    if (real.startsWith(`${folder}\\`.toLowerCase()))
      return { kind: 'someone', name: basename(folder) };
  }
  return undefined;
}

function ownerOf(account: unknown, handle: number): WindowsOwner {
  const { koffi, functions, sid } = api();
  if (functions.EqualSid(account, sid)) return { kind: 'mine' };
  try {
    // "Everyone", as on a drive that keeps no owners: that is nobody's name.
    if (functions.IsWellKnownSid(account, 1 /* WinWorldSid */))
      return { kind: 'someone' };
    if ([22, 26].some((kind) => functions.IsWellKnownSid(account, kind)))
      return placeOfSomeone(handle) ?? { kind: 'system' };
    const copy = Buffer.from(
      koffi.decode(account, 'uint8_t', functions.GetLengthSid(account)),
    );
    const number = accountNumber(copy);
    const known = knownAccounts.get(number) ?? lookUpAccount(copy);
    knownAccounts.set(number, known);
    // Whoever's profile it lies in brought it along from an old account.
    return known.kind === 'gone' ? (placeOfSomeone(handle) ?? known) : known;
  } catch {
    return { kind: 'someone' };
  }
}

/** Whose this is; throws when it can't even be looked at. */
export function windowsOwner(path: string): WindowsOwner {
  return windowsPathAccess(path).owner;
}

/**
 * The one rule about owners, asked by everything here that changes a right or
 * an owner, so that no caller can get around it.
 */
function assertMayChange(path: string): void {
  const { owner } = windowsPathAccess(path);
  if (owner.kind === 'someone')
    throw new WindowsOwnedBySomeoneError(path, owner.name);
}

/** One entry's list as it was, to the letter: also what was passed down. */
interface KeptList {
  path: string;
  list: Buffer;
}

/**
 * Before Windows passes a folder's new list on: what is inside and belongs to
 * a real other account keeps the list it has. Links are not followed. Should
 * this be cut off, nobody has lost a right; {@link putBack} does the rest.
 */
function keepOthersLists(folder: string, kept: KeptList[] = []): KeptList[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    // Can't be listed, so nothing is passed on in there either. The rest is
    // closed all the same.
    return kept;
  }
  for (const entry of entries) {
    dataFolderEntrySeen();
    if (entry.isSymbolicLink()) continue;
    const path = join(folder, entry.name);
    try {
      const access = windowsPathAccess(path);
      if (access.owner.kind !== 'someone') {
        if (entry.isDirectory()) keepOthersLists(path, kept);
      } else if (!access.ownList) {
        const list = listOf(path);
        kept.push({ path, list });
        keepList(path, list);
      }
    } catch {
      // Can't be looked at, so Windows can't pass anything on to it either.
    }
  }
  return kept;
}

/** The list of a path with its marks, as Windows stores it. */
function listOf(path: string): Buffer {
  const { functions } = api();
  const needed = [0];
  functions.GetFileSecurityW(forWindows(path), 4, null, 0, needed);
  const list = Buffer.alloc(needed[0]);
  if (
    !functions.GetFileSecurityW(forWindows(path), 4, list, list.length, needed)
  )
    throw new Error(
      `Windows path list read failed: ${functions.GetLastError()}`,
    );
  return list;
}

/**
 * Afterwards, others' entries get back exactly what they had, and that is
 * looked at. This call writes to that one entry alone and passes nothing on.
 */
function putBack(kept: readonly KeptList[]): void {
  const { functions } = api();
  const changed: string[] = [];
  for (const { path, list } of kept) {
    const same = () => {
      try {
        return listOf(path).equals(list);
      } catch {
        // Gone meanwhile is fine.
        return !existsSync(path);
      }
    };
    if (same()) continue;
    const back = Buffer.from(list);
    // SE_DACL_AUTO_INHERITED is only taken over when it is asked for (0x100).
    if (back[3] & 0x04) back[3] |= 0x01;
    functions.SetFileSecurityW(forWindows(path), 4, back);
    if (!same()) changed.push(path);
  }
  if (changed.length > 0) throw new WindowsOthersChangedError(changed[0]);
}

/**
 * The list a path has now, from here on its own. Written to this one entry
 * alone: what is inside is the other account's too, and stays as it is.
 */
function keepList(path: string, list: Buffer): void {
  const own = Buffer.from(list);
  own[3] |= 0x10; // SE_DACL_PROTECTED: nothing is passed down to it
  const start = own.readUInt32LE(16);
  if (start === 0) return;
  // Each entry says of itself that it was passed down (0x10).
  for (
    let at = start + 8, left = own.readUInt16LE(start + 4);
    left;
    left -= 1
  ) {
    own[at + 1] &= ~0x10;
    at += own.readUInt16LE(at + 2);
  }
  // When Windows refuses, `putBack` sees what became of it.
  api().functions.SetFileSecurityW(forWindows(path), 4, own);
}

/** Opens a file or directory only to read what `read` asks of it. */
function lookAt<T>(path: string, read: (handle: number) => T): T {
  const { functions } = api();
  const handle = functions.CreateFileW(
    forWindows(path),
    0x20000 /* READ_CONTROL */,
    7,
    null,
    3,
    0x02000000 /* FILE_FLAG_BACKUP_SEMANTICS */,
    0,
  ) as number;
  if (handle === -1)
    throw new Error(`Windows path open failed: ${functions.GetLastError()}`);
  try {
    return read(handle);
  } finally {
    functions.CloseHandle(handle);
  }
}

/**
 * Whether the volume that really holds this path keeps access lists; asked of
 * the path itself, so also for a drive mounted in a folder. Throws when
 * Windows doesn't say, which is not a no.
 */
export function windowsVolumeKeepsRights(path: string): boolean {
  return lookAt(path, (handle) => {
    const { functions } = api();
    const flags = [0];
    if (
      !functions.GetVolumeInformationByHandleW(
        handle,
        null,
        0,
        null,
        null,
        flags,
        null,
        0,
      )
    )
      throw new Error(
        `Windows volume read failed: ${functions.GetLastError()}`,
      );
    return (flags[0] & 0x8) !== 0; // FILE_PERSISTENT_ACLS
  });
}

/** Who gets into this file or directory. Reads only; throws when unknown. */
export function windowsPathAccess(path: string): WindowsPathAccess {
  return lookAt(path, accessOf);
}

function accessOf(handle: number): WindowsPathAccess {
  const { koffi, functions, sid } = api();
  const owner = [null];
  const dacl = [null];
  const security = [null];
  const status = functions.GetSecurityInfo(
    handle,
    1,
    5,
    owner,
    null,
    dacl,
    null,
    security,
  );
  if (status !== 0)
    throw new Error(`Windows path security read failed: ${status}`);
  try {
    const expected = (account: unknown) =>
      Boolean(functions.EqualSid(account, sid)) ||
      // Local system, administrators, and the two names for "its owner".
      [22, 26, 3, 71].some((kind) => functions.IsWellKnownSid(account, kind));
    const control = [0];
    if (!functions.GetSecurityDescriptorControl(security[0], control, [0]))
      throw new Error('Windows path control read failed');
    const ownList = (control[0] & 0x1000) !== 0;
    const whose = ownerOf(owner[0], handle);
    const foreignOwner = !expected(owner[0]) || whose.kind === 'someone';
    const access = (others: boolean): WindowsPathAccess => ({
      others: others || foreignOwner,
      ownList,
      foreignOwner,
      owner: whose,
    });
    // No list at all lets everybody in.
    if (!dacl[0]) return access(true);
    const information = Buffer.alloc(12);
    if (
      !functions.GetAclInformation(dacl[0], information, information.length, 2)
    )
      throw new Error('Windows path access list read failed');
    for (let index = 0; index < information.readUInt32LE(0); index += 1) {
      const ace = [null];
      if (!functions.GetAce(dacl[0], index, ace))
        throw new Error('Windows path access entry read failed');
      const header = Buffer.from(koffi.decode(ace[0], 'uint8_t', 4));
      // 0 and 9 allow, with the account at the same place; 1 and 10 refuse.
      if (header[0] === 1 || header[0] === 10) continue;
      if (header[0] !== 0 && header[0] !== 9) return access(true);
      const bytes = Buffer.from(
        koffi.decode(ace[0], 'uint8_t', header.readUInt16LE(2)),
      );
      const account = bytes.subarray(8);
      if (!isAppIdentity(account) && !expected(account)) return access(true);
    }
    return access(false);
  } finally {
    functions.LocalFree(security[0]);
  }
}

export function assertWindowsPrivateDirectory(directory: string): void {
  const ancestors = retainAncestors(
    join(directory, '.station-directory-check'),
    true,
  );
  try {
    const handle = ancestors[ancestors.length - 1];
    if (!assertPrivateHandle(handle, 'allow-inherited')) {
      const { functions } = api();
      const dacl = [null];
      const descriptor = [null];
      const readStatus = functions.GetSecurityInfo(
        handle,
        1,
        4,
        null,
        null,
        dacl,
        null,
        descriptor,
      );
      if (readStatus !== 0)
        throw new Error(
          `Windows private directory ACL read failed: ${readStatus}`,
        );
      try {
        const kept = keepOthersLists(directory);
        const status = functions.SetSecurityInfo(
          handle,
          1,
          0x80000004,
          null,
          null,
          dacl[0],
          null,
        );
        putBack(kept);
        if (status !== 0)
          throw new Error(
            `Windows private directory ACL migration failed: ${status}`,
          );
      } finally {
        functions.LocalFree(descriptor[0]);
      }
    }
    assertPrivateHandle(handle);
  } catch (error) {
    try {
      releaseAncestors(ancestors);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Windows private directory verification and cleanup failed',
      );
    }
    throw error;
  }
  releaseAncestors(ancestors);
}

export function openWindowsPrivateFile(
  file: string,
  operation: FileOperation,
  runtimeDescriptor = false,
): WindowsPrivateFile {
  const ancestors = retainAncestors(file);
  try {
    return openPrivateFile(file, operation, ancestors, runtimeDescriptor);
  } catch (error) {
    try {
      releaseAncestors(ancestors);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Windows private file open and cleanup failed',
      );
    }
    throw error;
  }
}

function releaseAncestors(ancestors: number[]): void {
  const { functions } = api();
  const failures: Error[] = [];
  for (let index = ancestors.length - 1; index >= 0; index--) {
    if (functions.CloseHandle(ancestors[index])) ancestors.splice(index, 1);
    else
      failures.push(
        new Error(
          `Windows private file ancestor close failed: ${functions.GetLastError()}`,
        ),
      );
  }
  if (failures.length)
    throw new AggregateError(
      failures,
      'Windows private file ancestor cleanup failed',
    );
}

/**
 * Keep the containing directories in place for a Windows pathname operation:
 * nobody can rename or delete one of them meanwhile. `use` gets the held
 * directory's final path, for {@link assertWindowsFileAt}.
 *
 * It doesn't protect what is in the held directory. A caller whose directory
 * others may write to has to check the file it opened.
 *
 * A directory that does not exist is an ENOENT.
 */
export async function withWindowsPlainAncestors<T>(
  file: string,
  use: (held: string) => Promise<T>,
): Promise<T> {
  const until = Date.now() + 2_000;
  let ancestors: number[] | undefined;
  while (!ancestors) {
    try {
      ancestors = openAncestors(file);
    } catch (error) {
      // Say it as Node does, so that a folder nobody has made yet is not taken
      // for one that somebody changed.
      if (isMissingFolder(error)) Object.assign(error, { code: 'ENOENT' });
      if (!isInUse(error) || Date.now() >= until) throw error;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
  try {
    return await use(finalPath(ancestors[ancestors.length - 1]));
  } finally {
    releaseAncestors(ancestors);
  }
}

/** Refuses an open file that isn't `name` in the directory held at `held`. */
export function assertWindowsFileAt(
  fd: number,
  held: string,
  name: string,
): void {
  const handle = api().functions.uv_get_osfhandle(fd) as number;
  if (handle === -1 || !samePath(finalPath(handle), join(held, name)))
    throw Object.assign(new Error('Windows opened a file somewhere else'), {
      code: 'ELOOP',
    });
}

const samePath = (one: string, other: string) =>
  one.toLowerCase() === other.toLowerCase();

/** A Windows call that writes a path and returns its length, or 0. */
function pathFrom(write: (buffer: Buffer, length: number) => number): string {
  const buffer = Buffer.alloc(32_768 * 2);
  const length = write(buffer, buffer.length / 2);
  if (length === 0 || length >= buffer.length / 2)
    throw new Error(
      `Windows path lookup failed: ${api().functions.GetLastError()}`,
    );
  return buffer.toString('utf16le', 0, length * 2).replace(/\\$/, '');
}

/** The same with a drive letter, or `\\server` for a network. */
function driveLetterPath(handle: number): string {
  return plainPath(
    pathFrom(
      (buffer, length) =>
        api().functions.GetFinalPathNameByHandleW(
          handle,
          buffer,
          length,
          0,
        ) as number,
    ),
  );
}

/** Where the open file or directory really is, by its volume's own name. */
function finalPath(handle: number): string {
  return pathFrom(
    (buffer, length) =>
      api().functions.GetFinalPathNameByHandleW(
        handle,
        buffer,
        length,
        0x2, // VOLUME_NAME_NT: also for volumes that have no drive letter
      ) as number,
  );
}

/** ERROR_FILE_NOT_FOUND and ERROR_PATH_NOT_FOUND, and nothing else. */
function isMissingFolder(error: unknown): error is Error {
  return (
    error instanceof Error &&
    'windowsError' in error &&
    (error.windowsError === 2 || error.windowsError === 3)
  );
}

/**
 * Whether `path` names `final`, both as Windows spells them and with short
 * names written out. `drive` is the final path of the drive that `path` is on.
 */
function leadsTo(path: string, final: string, drive: string): boolean {
  const names = (spelled: string) =>
    samePath(final, join(drive, spelled.slice(parse(spelled).root.length)));
  return (
    names(path) ||
    names(
      plainPath(
        pathFrom(
          (buffer, length) =>
            api().functions.GetLongPathNameW(
              forWindows(path),
              buffer,
              length,
            ) as number,
        ),
      ),
    )
  );
}

/** Whether the open file is the one at `path`, reached without a link. */
export function isWindowsFileAt(fd: number, path: string): boolean {
  const { functions } = api();
  const handle = functions.uv_get_osfhandle(fd) as number;
  const drive = functions.CreateFileW(
    forWindows(parse(resolve(path)).root),
    0x80, // FILE_READ_ATTRIBUTES
    7,
    null,
    3,
    0x02000000, // FILE_FLAG_BACKUP_SEMANTICS
    0,
  ) as number;
  if (handle === -1 || drive === -1) return false;
  try {
    return leadsTo(resolve(path), finalPath(handle), finalPath(drive));
  } finally {
    functions.CloseHandle(drive);
  }
}

/** Another program has the directory open and may delete it. */
function isInUse(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EBUSY';
}

/** As {@link openAncestors}; waits a moment when another program is in the way. */
function retainAncestors(file: string, privateDirectory = false): number[] {
  const until = Date.now() + 250; // everything else waits meanwhile
  while (true) {
    try {
      return openAncestors(file, privateDirectory);
    } catch (error) {
      if (!isInUse(error) || Date.now() >= until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/**
 * Opens every folder above `file` and keeps the last one, which holds it, in
 * place until {@link releaseAncestors}. Windows refuses to rename or delete a
 * folder that has an open one below it, so holding the last holds them all.
 * It does so only for a handle that asks to read, write or delete, and only
 * while deletion isn't shared. Others may still list the folder, and add,
 * rename and delete files in it.
 */
function openAncestors(file: string, privateDirectory = false): number[] {
  const { functions } = api();
  const holder = dirname(resolve(file));
  const paths: string[] = [];
  let current = holder;
  while (true) {
    paths.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const ancestors: number[] = [];
  try {
    for (const path of paths) {
      const handle = functions.CreateFileW(
        forWindows(path),
        path === holder
          ? privateDirectory
            ? 0x60081
            : 0x20081 // FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | READ_CONTROL
          : 0x80,
        3, // reading and writing, never deletion
        null,
        3,
        0x02200000,
        0,
      ) as number;
      if (handle === -1) {
        const failure = functions.GetLastError() as number;
        if (failure === 32 /* ERROR_SHARING_VIOLATION */)
          throw Object.assign(
            new Error(
              `Another program is using the folder ${path}. Close it there or wait a moment, then try again.`,
            ),
            { code: 'EBUSY' },
          );
        throw Object.assign(
          new Error(`Windows private file ancestor open failed: ${failure}`),
          { windowsError: failure },
        );
      }
      ancestors.push(handle);
      const information = Buffer.alloc(52);
      if (
        !functions.GetFileInformationByHandle(handle, information) ||
        (information.readUInt32LE(0) & 0x410) !== 0x10
      )
        throw new Error(
          'Windows private file ancestor is not a non-reparse directory',
        );
    }
    // A folder above could have been a link until the last one was held. From
    // then on none can move, so ask the held one where it really is. The drive
    // is asked too: it can stand for a folder (`subst`) or a network share.
    const drive = finalPath(ancestors[0]);
    const held = finalPath(ancestors[ancestors.length - 1]);
    if (!leadsTo(holder, held, drive))
      throw new Error('Windows private file ancestor changed while opening');
    return ancestors;
  } catch (error) {
    try {
      releaseAncestors(ancestors);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Windows private file ancestor open and cleanup failed',
      );
    }
    throw error;
  }
}

function privateAttributes(directory: boolean) {
  const { koffi, functions, sid } = api();
  // Both native pointers stay live with SECURITY_ATTRIBUTES in one allocation.
  const data = Buffer.alloc(24 + 40 + 16 + sid.length);
  const attributes = data.subarray(0, 24);
  const security = data.subarray(24, 64);
  const acl = data.subarray(64);
  if (
    !functions.InitializeAcl(acl, acl.length, 2) ||
    !functions.AddAccessAllowedAceEx(
      acl,
      2,
      directory ? 3 : 0,
      0x1f01ff,
      sid,
    ) ||
    !functions.InitializeSecurityDescriptor(security, 1) ||
    !functions.SetSecurityDescriptorOwner(security, sid, 0) ||
    !functions.SetSecurityDescriptorDacl(security, 1, acl, 0) ||
    !functions.SetSecurityDescriptorControl(security, 0x1000, 0x1000)
  ) {
    throw new Error(
      `Windows private file ACL setup failed: ${functions.GetLastError()}`,
    );
  }
  attributes.writeUInt32LE(attributes.length, 0);
  attributes.writeBigUInt64LE(koffi.address(security), 8);
  return { attributes, acl };
}

export function isWindowsFixedDrive(root: string): boolean {
  return api().functions.GetDriveTypeW(root) === 3;
}

let programData: string | undefined;

/** Windows can place the shared application data folder on another drive. */
export function windowsProgramDataDirectory(): string {
  if (programData) return programData;
  const shell = api().koffi.load('shell32.dll');
  const getFolder = shell.func(
    'int32_t __stdcall SHGetFolderPathW(intptr_t window, int folder, intptr_t token, uint32_t flags, _Out_ uint8_t *path)',
  );
  const buffer = Buffer.alloc(260 * 2);
  // CSIDL_COMMON_APPDATA | CSIDL_FLAG_DONT_VERIFY. Only ask for the name.
  const result = getFolder(0, 0x23 | 0x4000, 0, 0, buffer);
  const directory = buffer.toString('utf16le').split('\0')[0];
  if (result !== 0 || !directory || !/^[a-z]:\\/i.test(directory))
    throw new Error(
      'Windows could not locate the shared application data folder',
    );
  programData = directory;
  return directory;
}

/**
 * Makes one directory with its final DACL: the current user's alone, and so is
 * everything made inside it. False when the path is taken already; what is
 * there stays as it is, or with `replaceEmpty` makes room when it is empty.
 */
export function createWindowsPrivateDirectory(
  directory: string,
  replaceEmpty = false,
): boolean {
  const parents = retainAncestors(directory);
  try {
    const { functions } = api();
    const descriptor = privateAttributes(true);
    if (replaceEmpty && existsSync(directory)) {
      // A previous setup attempt may have left an empty folder. Only
      // remove an empty, plain directory while its parents are held.
      assertNoReparse(directory);
      if (readdirSync(directory).length === 0) rmdirSync(directory);
    }
    if (
      functions.CreateDirectoryW(forWindows(directory), descriptor.attributes)
    )
      return true;
    const error = functions.GetLastError();
    if (error === 183) return false;
    throw new Error(`Windows private directory creation failed: ${error}`);
  } finally {
    releaseAncestors(parents);
  }
}

/** Create with the final DACL, never repair or take ownership of a pre-existing directory. */
export function verifyWindowsPrivateTree(
  directory: string,
  create: boolean | 'replace-empty' = false,
): void {
  if (create)
    createWindowsPrivateDirectory(directory, create === 'replace-empty');
  const handles = retainAncestors(join(directory, '.station-directory-check'));
  try {
    assertPrivateHandle(handles[handles.length - 1], 'inheritable');
  } finally {
    releaseAncestors(handles);
  }
}

function openPrivateFile(
  file: string,
  operation: FileOperation,
  ancestors: number[],
  runtimeDescriptor: boolean,
): WindowsPrivateFile {
  const { functions, sid } = api();
  assertNoReparse(file);
  if (operation === 'log') assertExecutionSafeParent(ancestors, file);
  const continuity = operation === 'continuity';
  // Retain and verify the parent before accepting any inherited child ACE.
  if (continuity)
    assertPrivateHandle(ancestors[ancestors.length - 1], 'inheritable');
  const { attributes, acl } = privateAttributes(false);
  const handle = functions.CreateFileW(
    forWindows(file),
    fileAccess[operation],
    runtimeDescriptor ? (operation === 'log' ? 3 : 7) : 1,
    attributes,
    operation === 'read' || continuity ? 3 : operation === 'create' ? 1 : 4,
    0x00200000,
    0,
  ) as number;
  if (handle === -1)
    throw new Error(
      `Windows private file open failed: ${functions.GetLastError()}`,
    );
  try {
    assertNoReparse(file);
    const information = fileInformation(handle);
    if (continuity && information.readUInt32LE(40) !== 1)
      throw new Error('Windows continuity storage requires one link');
    if (operation === 'log') {
      const owner = [null];
      const descriptor = [null];
      const ownerStatus = functions.GetSecurityInfo(
        handle,
        1,
        1,
        owner,
        null,
        null,
        null,
        descriptor,
      );
      if (ownerStatus !== 0)
        throw new Error(
          `Windows private log owner read failed: ${ownerStatus}`,
        );
      try {
        // A log that Station makes is the person's own, also when it runs as
        // administrator (`privateAttributes`). This one was there before.
        if (!functions.EqualSid(owner[0], sid))
          throw new Error(
            `Station can't write its log to ${file}: the file belongs to another Windows account, or to the Administrators. Rename or delete it, then start Station again.`,
          );
        const status = functions.SetSecurityInfo(
          handle,
          1,
          0x80000004,
          null,
          null,
          acl,
          null,
        );
        if (status !== 0)
          throw new Error(`Windows private log ACL repair failed: ${status}`);
      } finally {
        functions.LocalFree(descriptor[0]);
      }
    }
    if (
      !assertPrivateHandle(
        handle,
        continuity ? 'continuity' : 'allow-inherited',
        operation === 'append' ? file : undefined,
      )
    ) {
      const status = functions.SetSecurityInfo(
        handle,
        1,
        continuity ? 0x80000005 : 0x80000004,
        continuity ? sid : null,
        null,
        acl,
        null,
      );
      if (status !== 0)
        throw new Error(`Windows private file ACL migration failed: ${status}`);
    }
    assertPrivateHandle(handle);
    assertPrivateFileBinding(handle, file);
    return new WindowsPrivateFile(handle, file, ancestors);
  } catch (error) {
    functions.CloseHandle(handle);
    throw error;
  }
}

function fileInformation(handle: number): Buffer {
  const { functions } = api();
  const information = Buffer.alloc(52);
  if (!functions.GetFileInformationByHandle(handle, information))
    throw new Error(
      `Windows private file identity failed: ${functions.GetLastError()}`,
    );
  if ((information.readUInt32LE(0) & 0x410) !== 0)
    throw new Error('Windows private file is not a regular non-reparse file');
  return information;
}

/**
 * Check the open Node file without taking ownership of its descriptor.
 * The caller has already confined the expected path to a local directory.
 */
export function verifyWindowsFileRead(
  fd: number,
  expectedPath: string,
  requireOwner: boolean,
): 'verified' | 'other-owner' {
  const { functions, sid } = api();
  const handle = functions.uv_get_osfhandle(fd) as number;
  if (handle === -1 || fileInformation(handle).readUInt32LE(40) !== 1)
    throw new Error('Windows could not verify a single file name');
  const buffer = Buffer.alloc((expectedPath.length + 5) * 2);
  const length = functions.GetFinalPathNameByHandleW(
    handle,
    buffer,
    buffer.length / 2,
    0,
  ) as number;
  const final = buffer.toString('utf16le', 0, length * 2);
  if (
    !length ||
    length >= buffer.length / 2 ||
    !/^\\\\\?\\[a-z]:\\/i.test(final) ||
    final.slice(4) !== expectedPath ||
    !isWindowsFixedDrive(parse(final.slice(4)).root)
  )
    throw new Error('Windows could not confirm the local file path');
  if (!requireOwner) return 'verified';
  const owner = [null];
  const descriptor = [null];
  if (
    functions.GetSecurityInfo(
      handle,
      1,
      1,
      owner,
      null,
      null,
      null,
      descriptor,
    ) !== 0
  )
    throw new Error('Windows could not read the picture owner');
  try {
    if (!owner[0]) throw new Error('Windows returned no picture owner');
    return functions.EqualSid(owner[0], sid) || isDefaultAdminOwner(owner[0])
      ? 'verified'
      : 'other-owner';
  } finally {
    functions.LocalFree(descriptor[0]);
  }
}

function fileIdentity(handle: number): Buffer {
  const information = fileInformation(handle);
  return Buffer.concat([
    information.subarray(28, 32),
    information.subarray(44, 52),
  ]);
}

function assertPrivateFileBinding(handle: number, file: string): void {
  const { functions } = api();
  assertNoReparse(file);
  const current = functions.CreateFileW(
    forWindows(file),
    0x80020000,
    7,
    null,
    3,
    0x00200000,
    0,
  ) as number;
  if (current === -1)
    throw new Error(
      `Windows private file binding open failed: ${functions.GetLastError()}`,
    );
  try {
    if (!fileIdentity(handle).equals(fileIdentity(current)))
      throw new Error('Windows private file generation changed');
    assertPrivateHandle(handle);
    assertNoReparse(file);
  } finally {
    functions.CloseHandle(current);
  }
}

function renamePrivateFile(
  handle: number,
  target: string,
  replace: boolean,
): void {
  const { functions } = api();
  assertNoReparse(target);
  assertPrivateHandle(handle);
  const name = Buffer.from(forWindows(target), 'utf16le');
  const information = Buffer.alloc(20 + name.length + 2);
  information[0] = replace ? 1 : 0;
  information.writeUInt32LE(name.length, 16);
  name.copy(information, 20);
  if (
    !functions.SetFileInformationByHandle(
      handle,
      3,
      information,
      information.length,
    )
  ) {
    throw new Error(
      `Windows private file rename failed: ${functions.GetLastError()}`,
    );
  }
}

function assertExecutionSafeParent(ancestors: number[], file: string): void {
  try {
    assertPrivateHandle(ancestors[ancestors.length - 1]);
  } catch {
    // Private as well when it belongs to the administrators. Only what this
    // can't tell costs a PowerShell process.
    if (!windowsPathAccess(dirname(resolve(file))).others) return;
    assertWindowsPathsTrusted(runWindowsTrustCommand, [
      {
        path: dirname(resolve(file)),
        kind: 'directory',
        policy: 'execution-safe',
      },
    ]);
  }
}

class WindowsPrivateFile {
  private closed = false;
  private descriptor: number | undefined;

  constructor(
    private readonly handle: number,
    private file: string,
    private readonly ancestors: number[],
  ) {}

  private verify(): void {
    if (this.closed) throw new Error('Windows private file handle is closed');
    assertPrivateFileBinding(this.handle, this.file);
  }

  fileDescriptor(): number {
    this.verify();
    if (this.descriptor === undefined) {
      const descriptor = api().functions.uv_open_osfhandle(
        this.handle,
      ) as number;
      if (descriptor < 0)
        throw new Error('Windows private file runtime descriptor open failed');
      this.descriptor = descriptor;
    }
    return this.descriptor;
  }

  private flush(): void {
    const { functions } = api();
    if (!functions.FlushFileBuffers(this.handle))
      throw new Error(
        `Windows private file flush failed: ${functions.GetLastError()}`,
      );
  }

  size(): number {
    this.verify();
    const information = fileInformation(this.handle);
    const size =
      information.readUInt32LE(32) * 0x100000000 + information.readUInt32LE(36);
    if (!Number.isSafeInteger(size))
      throw new Error('Windows private file is too large');
    return size;
  }

  read(maxBytes: number): Buffer {
    this.verify();
    const size = this.size();
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || size > maxBytes)
      throw new Error('Windows private file exceeds its read bound');
    const { functions } = api();
    if (!functions.SetFilePointerEx(this.handle, 0, null, 0))
      throw new Error(
        `Windows private file seek failed: ${functions.GetLastError()}`,
      );
    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(64 * 1024);
    let remaining = size;
    while (remaining > 0) {
      const count = [0];
      if (
        !functions.ReadFile(
          this.handle,
          buffer,
          Math.min(buffer.length, remaining),
          count,
          null,
        )
      )
        throw new Error(
          `Windows private file read failed: ${functions.GetLastError()}`,
        );
      if (count[0] === 0)
        throw new Error('Windows private file changed while reading');
      chunks.push(Buffer.from(buffer.subarray(0, count[0])));
      remaining -= count[0];
    }
    this.verify();
    if (this.size() !== size)
      throw new Error('Windows private file changed while reading');
    return Buffer.concat(chunks);
  }

  write(content: Buffer): void {
    this.verify();
    const { functions } = api();
    if (!functions.SetFilePointerEx(this.handle, 0, null, 2))
      throw new Error(
        `Windows private file seek failed: ${functions.GetLastError()}`,
      );
    let position = 0;
    while (position < content.length) {
      const count = [0];
      const remaining = content.subarray(position, position + 64 * 1024);
      if (
        !functions.WriteFile(
          this.handle,
          remaining,
          remaining.length,
          count,
          null,
        ) ||
        count[0] === 0
      )
        throw new Error(
          `Windows private file write failed: ${functions.GetLastError()}`,
        );
      position += count[0];
    }
    this.flush();
    this.verify();
  }

  truncate(): void {
    this.verify();
    const { functions } = api();
    if (
      !functions.SetFilePointerEx(this.handle, 0, null, 0) ||
      !functions.SetEndOfFile(this.handle)
    )
      throw new Error(
        `Windows private file truncate failed: ${functions.GetLastError()}`,
      );
    this.flush();
    this.verify();
  }

  /** FILE_RENAME_INFO with ReplaceIfExists=false arbitrates concurrent installers. */
  publishNew(target: string): void {
    if (dirname(resolve(target)) !== dirname(resolve(this.file)))
      throw new Error('Windows publication must retain its directory');
    this.verify();
    assertPrivateHandle(
      this.ancestors[this.ancestors.length - 1],
      'inheritable',
    );
    if (fileInformation(this.handle).readUInt32LE(40) !== 1)
      throw new Error('Windows publication requires one link');
    renamePrivateFile(this.handle, target, false);
    this.file = target;
    this.verify();
  }

  rename(target: string): void {
    if (
      dirname(resolve(target)).toLowerCase() !==
      dirname(resolve(this.file)).toLowerCase()
    )
      throw new Error('Windows private file rename must retain its directory');
    this.verify();
    assertExecutionSafeParent(this.ancestors, target);
    const replace = existsSync(target);
    if (replace) withPrivateFile(target, 'read', () => undefined);
    renamePrivateFile(this.handle, target, replace);
    this.file = target;
    this.verify();
  }

  discard(unpublishedPath: string): void {
    if (resolve(this.file) !== resolve(unpublishedPath)) return;
    this.verify();
    const { functions } = api();
    if (
      !functions.SetFileInformationByHandle(this.handle, 4, Buffer.from([1]), 1)
    )
      throw new Error(
        `Windows private file cleanup failed: ${functions.GetLastError()}`,
      );
  }

  close(): void {
    const { functions } = api();
    if (!this.closed) {
      if (this.descriptor !== undefined) {
        closeSync(this.descriptor);
      } else if (!functions.CloseHandle(this.handle))
        throw new Error(
          `Windows private file close failed: ${functions.GetLastError()}`,
        );
      this.closed = true;
    }
    releaseAncestors(this.ancestors);
  }
}

export function appendWindowsPrivateJournal(
  file: string,
  line: string,
  maxBytes: number,
): void {
  const temporary = join(
    dirname(file),
    `.lifecycle-journal-${randomUUID()}.tmp`,
  );
  withPrivateFile(file, 'append', (journal) => {
    const content = Buffer.from(line);
    if (journal.size() + content.length > maxBytes) {
      withPrivateFile(temporary, 'create', (retained) => {
        try {
          retained.write(journal.read(2 ** 31 - 1));
          retained.rename(`${file}.previous`);
          fsyncDirectorySync(dirname(file));
        } catch (error) {
          try {
            retained.discard(temporary);
          } catch (cleanupError) {
            throw new AggregateError(
              [error, cleanupError],
              'Windows journal rotation and cleanup failed',
            );
          }
          throw error;
        }
      });
      journal.truncate();
    }
    journal.write(content);
  });
}

function withPrivateFile<Result>(
  file: string,
  operation: FileOperation,
  action: (descriptor: WindowsPrivateFile) => Result,
): Result {
  const descriptor = openWindowsPrivateFile(file, operation);
  let result: Result;
  try {
    result = action(descriptor);
  } catch (failure) {
    try {
      descriptor.close();
    } catch (error) {
      throw new AggregateError(
        [failure, error],
        'Windows private file operation and close failed',
      );
    }
    throw failure;
  }
  descriptor.close();
  return result;
}

export function readWindowsPrivateFile(file: string, maxBytes: number): Buffer {
  return withPrivateFile(file, 'read', (descriptor) =>
    descriptor.read(maxBytes),
  );
}
