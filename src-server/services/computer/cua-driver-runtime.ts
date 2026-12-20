import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

/**
 * A private, bounded Cua Driver runtime: one `cua-driver mcp` child Station
 * owns over stdio, started under a capability manifest that names exactly
 * what this runtime may touch. Station never forwards a tool name or
 * argument from an Agent; the callers in this folder build every call.
 *
 * Two kinds exist:
 * - `discovery`: lists windows for the operator's picker and reads OS
 *   permission state. It holds display observation (the driver requires it
 *   to enumerate windows) but no capture or input tool.
 * - `window`: observes (and with control, acts on) the ONE `{pid,
 *   window_id}` the operator approved. `desktop.display` stays false, so no
 *   full-display capture or screen-coordinate input is admitted.
 */

export type CuaRuntimeKind =
  | { kind: 'discovery' }
  | { kind: 'window'; pid: number; windowId: number; control: boolean };

export interface CuaImage {
  data: Buffer;
  mimeType: string;
}

export interface CuaToolResult {
  isError: boolean;
  /** A driver error code found in the result, e.g. `window_target_not_found`. */
  errorCode?: string;
  text: string;
  structured?: Record<string, unknown>;
  images: CuaImage[];
}

export interface CuaDriverRuntime {
  call(
    tool: string,
    args: Record<string, unknown>,
    options?: { timeoutMs?: number },
  ): Promise<CuaToolResult>;
  close(): Promise<void>;
  /** Fires once when the child exits or the connection drops. */
  onClosed(listener: () => void): void;
  readonly closed: boolean;
}

/** Start a runtime from an executable the host probe already admitted. */
export type CuaDriverLauncher = (
  kind: CuaRuntimeKind,
  executable: string,
) => Promise<CuaDriverRuntime>;

const OBSERVE_TOOLS = ['start_session', 'end_session', 'get_window_state'];
// No `press_key`: untargeted background keystrokes reach the process's
// focused element, which can be another window of the same process.
// `type_text` is only ever called with an element token of this window.
const CONTROL_TOOLS = ['click', 'scroll', 'type_text'];
// Listing windows needs display observation in the manifest, so the
// operator-only discovery runtime holds `display: true` with no capture or
// input tool at all. It never sees a window's pixels.
const DISCOVERY_TOOLS = ['list_windows', 'check_permissions'];

/** The capability manifest a runtime of this kind starts under. */
export function cuaCapabilityManifest(
  kind: CuaRuntimeKind,
): Record<string, unknown> {
  if (kind.kind === 'discovery')
    return {
      version: 3,
      expires_after: '10m',
      idle_timeout: '2m',
      allow: { tools: DISCOVERY_TOOLS },
      resources: { desktop: { display: true } },
    };
  return {
    version: 3,
    expires_after: '65m',
    idle_timeout: '30m',
    allow: {
      tools: kind.control
        ? [...OBSERVE_TOOLS, ...CONTROL_TOOLS]
        : OBSERVE_TOOLS,
    },
    resources: {
      desktop: {
        windows: [{ pid: kind.pid, window_id: kind.windowId }],
        display: false,
      },
    },
  };
}

/** Driver error codes Station reacts to; any other is reported generically. */
const KNOWN_ERROR_CODES = [
  'window_target_not_found',
  'ambiguous_window_target',
  'bounded_resource_outside_manifest',
  'permission_denied',
  'authorization_required',
  'authorization_suspended',
  'security_prompt_protected',
  'session_ended',
  'background_unavailable',
  'user_busy',
  'screen_locked',
  'stale_element_token',
  'target_focus_unconfirmed',
  'stale_revision',
  'facility_unavailable',
] as const;

export type CuaKnownErrorCode = (typeof KNOWN_ERROR_CODES)[number];

function findErrorCode(
  text: string,
  structured?: Record<string, unknown>,
): string | undefined {
  const refusal = structured?.refusal as Record<string, unknown> | undefined;
  const error = structured?.error as Record<string, unknown> | undefined;
  for (const candidate of [
    refusal?.code,
    structured?.error_code,
    structured?.code,
    error?.code,
  ])
    if (typeof candidate === 'string' && /^[a-z_]{3,64}$/.test(candidate))
      return candidate;
  return KNOWN_ERROR_CODES.find((code) => text.includes(code));
}

/** Normalize an MCP `tools/call` result without trusting its shape. */
export function parseCuaToolResult(raw: unknown): CuaToolResult {
  const record =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const content = Array.isArray(record.content) ? record.content : [];
  const texts: string[] = [];
  const images: CuaImage[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const item = block as Record<string, unknown>;
    if (item.type === 'text' && typeof item.text === 'string')
      texts.push(item.text);
    if (
      item.type === 'image' &&
      typeof item.data === 'string' &&
      typeof item.mimeType === 'string' &&
      (item.mimeType === 'image/png' || item.mimeType === 'image/jpeg')
    )
      images.push({
        data: Buffer.from(item.data, 'base64'),
        mimeType: item.mimeType,
      });
  }
  const structured =
    record.structuredContent &&
    typeof record.structuredContent === 'object' &&
    !Array.isArray(record.structuredContent)
      ? (record.structuredContent as Record<string, unknown>)
      : undefined;
  const text = texts.join('\n');
  const isError = record.isError === true;
  const errorCode = isError ? findErrorCode(text, structured) : undefined;
  return {
    isError,
    ...(errorCode ? { errorCode } : {}),
    text,
    ...(structured ? { structured } : {}),
    images,
  };
}

/** Environment names passed through to the driver; nothing else is inherited. */
const PASSTHROUGH_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'TMPDIR',
  // X11 session
  'DISPLAY',
  'XAUTHORITY',
  'XDG_RUNTIME_DIR',
  'XDG_SESSION_TYPE',
  'DBUS_SESSION_BUS_ADDRESS',
  // Windows session
  'SystemRoot',
  'SystemDrive',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'SESSIONNAME',
  'COMPUTERNAME',
  'USERNAME',
  'PATHEXT',
  'ComSpec',
  'windir',
];

export function cuaDriverEnvironment(
  manifestPath: string,
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSTHROUGH_ENV) {
    const value = source[name];
    if (typeof value === 'string') env[name] = value;
  }
  Object.assign(env, {
    CUA_DRIVER_PERMISSION_MODE: 'bounded',
    CUA_DRIVER_CAPABILITY_MANIFEST_FILE: manifestPath,
    CUA_DRIVER_CAPABILITY_MANIFEST_APPROVED: '1',
    // The driver phones home and self-updates by default; Station turns both off.
    CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
    CUA_DRIVER_RS_UPDATE_CHECK: 'false',
    // Never start `/usr/sbin/screencapture`, which can raise unrelated prompts.
    CUA_DRIVER_DISABLE_SCREENCAPTURE: '1',
    CUA_DRIVER_WINDOW_CHANGE_TIMEOUT_MS: '300',
  });
  if (platform === 'darwin') env.CUA_DRIVER_EMBEDDED = '1';
  return env;
}

/**
 * The argv for a private stdio runtime. On macOS `--direct --embedded` makes
 * this child own the runtime (so the manifest applies to it, not to a shared
 * CuaDriver.app daemon) and never raise its own permission prompts.
 */
export function cuaDriverArgs(platform: NodeJS.Platform = process.platform) {
  const args = ['mcp', '--legacy-mcp'];
  if (platform === 'darwin')
    args.push(
      '--direct',
      '--embedded',
      '--host-bundle-id',
      'io.kontourai.station',
    );
  return args;
}

const CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_CALL_TIMEOUT_MS = 8_000;

/** Launch real `cua-driver` runtimes from one resolved executable. */
export function createCuaDriverLauncher(options: {
  /** A private folder for this Station's manifests. */
  manifestDir: string;
}): CuaDriverLauncher {
  return async (kind, executable) => {
    mkdirSync(options.manifestDir, { recursive: true, mode: 0o700 });
    const manifestPath = join(options.manifestDir, `${randomUUID()}.json`);
    writeFileSync(manifestPath, JSON.stringify(cuaCapabilityManifest(kind)), {
      mode: 0o600,
    });
    try {
      chmodSync(manifestPath, 0o600);
    } catch {
      // Windows ignores POSIX modes; the folder is in the Station home.
    }
    const removeManifest = () => rmSync(manifestPath, { force: true });
    const transport = new StdioClientTransport({
      command: executable,
      args: cuaDriverArgs(),
      env: cuaDriverEnvironment(manifestPath),
      stderr: 'ignore',
    });
    const client = new Client(
      { name: 'station-computer-access', version: '1' },
      { versionNegotiation: { mode: 'legacy' } },
    );
    const listeners = new Set<() => void>();
    let closed = false;
    const markClosed = () => {
      if (closed) return;
      closed = true;
      removeManifest();
      for (const listener of listeners) listener();
      listeners.clear();
    };
    transport.onclose = markClosed;
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    } catch (error) {
      markClosed();
      await transport.close().catch(() => undefined);
      throw error;
    }
    return {
      get closed() {
        return closed;
      },
      onClosed(listener) {
        if (closed) listener();
        else listeners.add(listener);
      },
      async call(tool, args, callOptions) {
        if (closed) throw new Error('cua-driver-closed');
        const raw = await client.callTool(
          { name: tool, arguments: args },
          { timeout: callOptions?.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS },
        );
        return parseCuaToolResult(raw);
      },
      async close() {
        try {
          await client.close();
        } finally {
          await transport.close().catch(() => undefined);
          markClosed();
        }
      },
    };
  };
}
