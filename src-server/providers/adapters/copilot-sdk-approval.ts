/**
 * How Station's approval mode answers the Copilot runtime's permission
 * requests (docs/decisions/copilot-sdk-engine.md).
 *
 * Every session is created with `permissionMode: 'manual'`, so the runtime's
 * own automatic modes (`assisted`, an LLM judge; `allow-all`) never answer for
 * Station. Each request the runtime raises reaches the SDK's
 * `onPermissionRequest`, and this module decides who answers it:
 *
 * - `ask`: Station allows a read inside the session's working directory;
 *   everything else goes to a person through Station's approval card.
 * - `auto`: as `ask`, and Station also allows a file write inside the working
 *   directory.
 *
 * "Inside" compares real paths (symlinks resolved) against the working
 * directory's real path, and needs the runtime's `resolvedPath`: a read or
 * write without one goes to a person. A request managed policy marks
 * (`managedApprovalRequired`) always goes to a person, in every mode.
 * - `never` (full access): Station allows every request. Applied only to a
 *   `host` session: the Copilot runtime gives Station no process sandbox to
 *   confine it with, so full access elsewhere applies `auto`, as it does for
 *   an ACP engine.
 *
 * Not governed by Station: approvals a person saved in the Copilot CLI itself
 * (for example "approve for this location"). The runtime applies them without
 * raising a request, so no Station mode can narrow them.
 *
 * Request shapes: `PermissionRequest` in `@github/copilot-sdk`
 * `dist/generated/session-events.d.ts` (1.0.32), mirrored in
 * github/copilot-sdk `nodejs/src/generated/session-events.ts`.
 */
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import type {
  PermissionRequest,
  PermissionRequestResult,
} from '@github/copilot-sdk';
import type {
  ApprovalMode,
  StationConfinement,
} from '@kontourai/station-contracts/provider';
import type { EngineToolKind } from '@kontourai/station-contracts/runtime-events';

export type CopilotAppliedApprovalMode = 'ask' | 'auto' | 'never';

/**
 * The mode a session applies for a requested one. Unlike an ACP engine, a
 * Copilot SDK session has no "engine decides" setting: with no requested mode
 * Station still answers every request, at the strictest mode.
 */
export function copilotAppliedApprovalMode(
  requested: ApprovalMode | undefined,
  confinement: StationConfinement | undefined,
): CopilotAppliedApprovalMode {
  if (requested === 'never') return confinement === 'host' ? 'never' : 'auto';
  if (requested === 'auto') return 'auto';
  return 'ask';
}

/** The filesystem reads `copilotRealPath` makes; replaceable in tests. */
export interface CopilotRealPathFs {
  realpath(path: string): string;
  lstat(path: string): { isSymbolicLink(): boolean };
  readlink(path: string): string;
}

const NODE_REAL_PATH_FS: CopilotRealPathFs = {
  realpath: (path) => realpathSync.native(path),
  lstat: (path) => lstatSync(path),
  readlink: (path) => readlinkSync(path),
};

/** Symlinks followed for one path before it counts as unresolvable. */
const SYMLINK_HOPS_MAX = 32;

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** The root of an absolute path and its segments, `.` dropped, `..` kept. */
function pathSegments(absolute: string): { root: string; segments: string[] } {
  const root = parse(absolute).root;
  const segments = absolute
    .slice(root.length)
    .split(/[\\/]+/)
    .filter((segment) => segment !== '' && segment !== '.');
  return { root, segments };
}

/**
 * The real path of `target` (absolute, or relative to the real directory
 * `base`), resolved one segment at a time the way the kernel does:
 *
 * - an existing component is replaced by its real path;
 * - `..` leaves the real directory reached so far, never a lexical parent
 *   (`path.resolve` and `path.join` collapse `..` before links resolve, which
 *   the kernel does not);
 * - a dangling symlink is followed to where it points, its target read
 *   relative to the link's real directory, since a write through it lands
 *   there; more than {@link SYMLINK_HOPS_MAX} links is unresolvable;
 * - a name that does not exist yet is kept as named.
 *
 * `undefined` when any step fails for a reason other than not existing, so
 * the caller asks a person.
 *
 * Time of check only: the runtime acts after Station answers, so a link
 * swapped in between is not seen. This narrows what Station approves without
 * a person; it does not confine the engine.
 */
export function copilotRealPath(
  target: string,
  base: string,
  fs: CopilotRealPathFs = NODE_REAL_PATH_FS,
  hops = 0,
): string | undefined {
  if (hops > SYMLINK_HOPS_MAX) return undefined;
  const { root, segments } = pathSegments(
    isAbsolute(target) ? target : `${base}${sep}${target}`,
  );
  let current: string;
  try {
    current = fs.realpath(root);
  } catch {
    return undefined;
  }
  for (const segment of segments) {
    if (segment === '..') {
      current = dirname(current);
      continue;
    }
    const candidate = join(current, segment);
    try {
      current = fs.realpath(candidate);
      continue;
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') return undefined;
    }
    // Missing: a dangling symlink, or a name not created yet.
    let link: string | undefined;
    try {
      if (fs.lstat(candidate).isSymbolicLink()) link = fs.readlink(candidate);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') return undefined;
    }
    if (link === undefined) {
      current = candidate;
      continue;
    }
    const followed = copilotRealPath(link, current, fs, hops + 1);
    if (followed === undefined) return undefined;
    current = followed;
  }
  return current;
}

function within(directory: string, real: string): boolean {
  const rel = relative(directory, real);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * The real paths a read or write request touches, or `undefined` when they
 * cannot all be established. The runtime's `resolvedPath` (optional and
 * experimental in the SDK) is required: without it the request names a path
 * Station cannot tie to a file, so a person decides. A write also checks every
 * `fileEdits[].before/after.path`.
 */
function requestRealPaths(
  request: PermissionRequest,
  realCwd: string,
): string[] | undefined {
  if (request.kind !== 'read' && request.kind !== 'write') return undefined;
  if (!request.resolvedPath) return undefined;
  const named = [request.resolvedPath];
  if (request.kind === 'write')
    for (const edit of request.fileEdits ?? []) {
      if (edit.before) named.push(edit.before.path);
      if (edit.after) named.push(edit.after.path);
    }
  const real: string[] = [];
  for (const path of named) {
    const resolved = copilotRealPath(path, realCwd);
    if (resolved === undefined) return undefined;
    real.push(resolved);
  }
  return real;
}

/**
 * Whether the runtime requires a person for this request: managed policy
 * marks it on the request and, on newer runtimes, on the derived prompt the
 * SDK passes as the handler's second argument. Either marker routes the
 * request to a person, whatever the mode or any session grant.
 */
export function copilotManagedApprovalRequired(
  request: PermissionRequest,
  invocation?: { promptRequest?: unknown },
): boolean {
  const prompt = invocation?.promptRequest as
    | { managedApprovalRequired?: unknown }
    | undefined;
  return (
    request.managedApprovalRequired === true ||
    prompt?.managedApprovalRequired === true
  );
}

/** What a session's approval decisions are made against. */
export interface CopilotApprovalScope {
  /**
   * The real path of the session's working directory; `undefined` when it
   * could not be resolved, so no read or write is "inside" and every one
   * goes to a person.
   */
  realCwd: string | undefined;
  grants: ReadonlySet<string>;
}

/**
 * The key a write grant is remembered under: the exact real files the write
 * touches (`requestRealPaths`), in a stable order.
 */
function writeGrantKey(real: readonly string[]): string {
  return `write:${JSON.stringify([...new Set(real)].sort())}`;
}

/**
 * The key a person's "allow for this session" answer is remembered under, or
 * `undefined` when that answer is taken as a one-call allow. A shell grant
 * covers the exact command text only; an MCP grant one server's tool; a read
 * grant the files directly in the file's real directory (not below it); a
 * write grant a later write of exactly the same real files (#6077: the
 * matching call the choice advertises, never another write). A managed
 * request never records a grant.
 */
export function copilotSessionGrantKey(
  request: PermissionRequest,
  realCwd: string | undefined,
  managed: boolean,
): string | undefined {
  if (managed) return undefined;
  switch (request.kind) {
    case 'shell':
      return `shell:${request.fullCommandText}`;
    case 'write': {
      if (realCwd === undefined) return undefined;
      const real = requestRealPaths(request, realCwd);
      return real ? writeGrantKey(real) : undefined;
    }
    case 'read': {
      if (realCwd === undefined) return undefined;
      const real = requestRealPaths(request, realCwd);
      return real?.length === 1 ? `read-dir:${dirname(real[0])}` : undefined;
    }
    case 'url':
      return `url:${request.url}`;
    case 'mcp':
      return `mcp:${request.serverName}/${request.toolName}`;
    default:
      return undefined;
  }
}

/**
 * Whether a person's read grant covers `real`: the grant names one real
 * directory, and covers the files directly in it, never its subdirectories
 * (a grant for `~/notes.txt` must not reach `~/.ssh`).
 */
function readGranted(grants: ReadonlySet<string>, real: string): boolean {
  return grants.has(`read-dir:${dirname(real)}`);
}

/** Whether Station allows this request without asking a person. */
export function copilotModeAllows(
  mode: CopilotAppliedApprovalMode,
  request: PermissionRequest,
  scope: CopilotApprovalScope,
  managed: boolean,
): boolean {
  if (managed) return false;
  if (mode === 'never') return true;
  if (request.kind === 'read' || request.kind === 'write') {
    const realCwd = scope.realCwd;
    if (realCwd === undefined) return false;
    const real = requestRealPaths(request, realCwd);
    if (!real) return false;
    const inside = real.every((path) => within(realCwd, path));
    if (request.kind === 'read')
      return inside || real.every((path) => readGranted(scope.grants, path));
    // `auto` allows a write inside the working directory; a person's
    // session grant allows a later write of exactly the files it was given
    // for (#6077), and no other write.
    return (inside && mode === 'auto') || scope.grants.has(writeGrantKey(real));
  }
  const grant = copilotSessionGrantKey(request, scope.realCwd, false);
  return grant !== undefined && scope.grants.has(grant);
}

const VIEW_TEXT_MAX_CHARS = 8_000;

function bounded(text: string): string {
  return text.length > VIEW_TEXT_MAX_CHARS
    ? `${text.slice(0, VIEW_TEXT_MAX_CHARS)}…`
    : text;
}

interface CopilotPermissionView {
  title: string;
  toolName: string;
  toolKind: EngineToolKind;
  toolInput: Record<string, unknown>;
}

/** What Station's approval card shows for a request. */
export function copilotPermissionView(
  request: PermissionRequest,
): CopilotPermissionView {
  switch (request.kind) {
    case 'shell':
      return {
        title: 'Run a command',
        toolName: 'shell',
        toolKind: 'execute',
        toolInput: {
          command: bounded(request.fullCommandText),
          intention: request.intention,
        },
      };
    case 'write':
      return {
        title: 'Edit a file',
        toolName: 'write',
        toolKind: 'edit',
        toolInput: {
          path: request.fileName,
          diff: bounded(request.diff),
          intention: request.intention,
        },
      };
    case 'read':
      return {
        title: 'Read a file',
        toolName: 'read',
        toolKind: 'read',
        toolInput: { path: request.path, intention: request.intention },
      };
    case 'url':
      return {
        title: 'Fetch a URL',
        toolName: 'url',
        toolKind: 'fetch',
        toolInput: { url: request.url, intention: request.intention },
      };
    case 'mcp':
      return {
        title: `Use ${request.serverName}: ${request.toolTitle}`,
        toolName: `${request.serverName}/${request.toolName}`,
        toolKind: 'other',
        toolInput: {
          server: request.serverName,
          tool: request.toolName,
          ...(request.args !== undefined ? { arguments: request.args } : {}),
        },
      };
    case 'memory':
      return {
        title: 'Remember a fact',
        toolName: 'memory',
        toolKind: 'other',
        toolInput: { fact: bounded(request.fact) },
      };
    case 'custom-tool':
    case 'hook':
      return {
        title: `Use ${request.toolName}`,
        toolName: request.toolName,
        toolKind: 'other',
        toolInput: {},
      };
    default:
      return {
        title: `Allow a ${request.kind} request`,
        toolName: request.kind,
        toolKind: 'other',
        toolInput: {},
      };
  }
}

/** The SDK result for a person's answer. */
export function copilotPermissionResult(
  decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
): PermissionRequestResult {
  switch (decision) {
    case 'accept':
    case 'acceptForSession':
      // A session grant is remembered by Station (`copilotSessionGrantKey`),
      // never handed to the runtime as a wider rule of its own.
      return { kind: 'approve-once' };
    case 'decline':
      return { kind: 'reject' };
    case 'cancel':
      return { kind: 'user-not-available' };
  }
}
