/**
 * Finding and reading Tailscale the same way in every Station process.
 *
 * The server (public pairing origins, browser Origin admission) and the CLI
 * (`station environment offer --tailscale`) both invoke the `tailscale`
 * command and both decide which Serve mappings are this Station's. They share
 * one executable list, so a CLI started from a GUI-launched app (no shell
 * PATH) finds the macOS app bundle the server already uses, and one ownership
 * rule, so the address the CLI publishes is one the server admits as its own.
 */

import { execFile } from 'node:child_process';
import { isObjectRecord as isRecord } from './object-record.js';

export interface TailscaleCliResult {
  readonly stdout: string;
  /** `null` when the CLI could not be executed at all. */
  readonly exitCode: number | null;
  /** True only when the executable does not exist; installed failures are unverifiable. */
  readonly unavailable?: boolean;
  /**
   * True when the executable exists but this process may not run it. Not
   * `unavailable`: an installed Tailscale stays unverifiable, never absent.
   */
  readonly notExecutable?: boolean;
}

export type TailscaleCli = (
  args: readonly string[],
) => Promise<TailscaleCliResult>;

/**
 * Tailscale's signed macOS app-bundle command. This is a reviewed, constant
 * path — never a value derived from a request, configuration, or PATH entry.
 */
export const TAILSCALE_MACOS_APP_CLI =
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

/** Only what the CLI needs to find its user; no loader or `TS_*` variables. */
export function trustedTailscaleEnvironment(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const keep =
    platform === 'win32'
      ? [
          'SystemRoot',
          'windir',
          'USERPROFILE',
          'LOCALAPPDATA',
          'APPDATA',
          'ProgramData',
          'TEMP',
          'TMP',
        ]
      : ['HOME', 'USER', 'LOGNAME', 'TMPDIR'];
  const out: NodeJS.ProcessEnv = {};
  for (const key of keep) if (env[key] !== undefined) out[key] = env[key];
  out.PATH =
    platform === 'win32'
      ? `${env.SystemRoot ?? 'C:\\Windows'}\\System32`
      : '/usr/bin:/bin:/usr/sbin:/sbin';
  // The macOS app binary is the GUI unless told otherwise; with no shell
  // around it (`SHLVL` unset, as for a GUI-launched sidecar) it tries to
  // start the GUI and fails. This is Tailscale's switch for CLI mode.
  if (platform === 'darwin') out.TAILSCALE_BE_CLI = '1';
  return out;
}

/**
 * Ordered executable names this process is permitted to invoke. A GUI-launched
 * packaged app does not inherit an interactive shell PATH, so macOS tries the
 * official app bundle before the ordinary PATH installation.
 */
export function tailscaleCliExecutableCandidates(
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  return platform === 'darwin'
    ? [TAILSCALE_MACOS_APP_CLI, 'tailscale']
    : ['tailscale'];
}

export type TailscaleCliExecutor = (
  executable: string,
  args: readonly string[],
) => Promise<TailscaleCliResult>;

/** Loopback hosts a serve mapping may name for a port on this machine. */
const LOOPBACK_PROXY_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
  '::1',
]);

/**
 * A MagicDNS name, lowercased and trailing-dot-stripped. Deliberately strict:
 * this becomes the authority a paired device is told to trust, so anything
 * that is not a plain `*.ts.net` hostname is refused rather than coerced.
 */
export function parseMagicDnsHost(statusJson: string): string | undefined {
  let status: unknown;
  try {
    status = JSON.parse(statusJson);
  } catch {
    return undefined;
  }
  if (!status || typeof status !== 'object' || Array.isArray(status)) {
    return undefined;
  }
  const self = (status as { Self?: unknown }).Self;
  if (!self || typeof self !== 'object' || Array.isArray(self))
    return undefined;
  const record = self as { DNSName?: unknown; Online?: unknown };
  if (record.Online === false) return undefined;
  if (typeof record.DNSName !== 'string') return undefined;
  const host = record.DNSName.replace(/\.$/, '').toLowerCase();
  if (
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      host,
    ) ||
    !host.endsWith('.ts.net')
  ) {
    return undefined;
  }
  return host;
}

/** The local port a serve handler proxies to, when it proxies to this machine. */
function loopbackProxyPort(handler: unknown): number | undefined {
  if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
    return undefined;
  }
  const proxy = (handler as { Proxy?: unknown }).Proxy;
  if (typeof proxy !== 'string') return undefined;
  let target: URL;
  try {
    target = new URL(proxy);
  } catch {
    return undefined;
  }
  if (target.protocol !== 'http:') return undefined;
  if (!LOOPBACK_PROXY_HOSTS.has(target.hostname)) return undefined;
  if (target.pathname !== '/' && target.pathname !== '') return undefined;
  if (target.search || target.hash) return undefined;
  const port = Number(target.port);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined;
}

interface ServeOriginCandidate {
  readonly origin: string;
  /**
   * True only when the daemon would serve nothing but this Station at the
   * origin: every handler proxies to one of `localPorts`, Funnel is off for
   * the authority, no raw TCP forward replaces the web listener, and no
   * foreground `serve` session overrides it.
   */
  readonly ownedByStation: boolean;
}

/** Every `host:port` a foreground session configures or exposes through Funnel. */
function foregroundOrFunnelAuthorities(
  config: Record<string, unknown>,
): Set<string> {
  const authorities = new Set<string>();
  const funnel = config.AllowFunnel;
  if (isRecord(funnel)) {
    for (const [authority, allowed] of Object.entries(funnel)) {
      if (allowed === true) authorities.add(authority.toLowerCase());
    }
  }
  const foreground = config.Foreground;
  if (isRecord(foreground)) {
    for (const session of Object.values(foreground)) {
      if (!isRecord(session)) continue;
      if (isRecord(session.Web)) {
        for (const authority of Object.keys(session.Web)) {
          authorities.add(authority.toLowerCase());
        }
      }
      for (const authority of foregroundOrFunnelAuthorities(session)) {
        authorities.add(authority);
      }
    }
  }
  return authorities;
}

/** Root-handler candidates on this node's MagicDNS authority, in canonical order. */
function serveOriginCandidates(
  serveJson: string,
  magicDnsHost: string,
  localPorts: readonly number[],
): readonly ServeOriginCandidate[] | undefined {
  let serve: unknown;
  try {
    serve = JSON.parse(serveJson);
  } catch {
    return undefined;
  }
  if (!isRecord(serve)) return undefined;
  const web = serve.Web;
  if (!isRecord(web)) return undefined;
  const wanted = new Set(localPorts);
  const unowned = foregroundOrFunnelAuthorities(serve);
  const tcp = isRecord(serve.TCP) ? serve.TCP : {};
  const candidates: ServeOriginCandidate[] = [];
  for (const [authority, listener] of Object.entries(web)) {
    // Keys are `host:port`; IPv6 literals never appear here because a serve
    // listener is published on the node's own MagicDNS authority.
    const separator = authority.lastIndexOf(':');
    if (separator <= 0) continue;
    const host = authority.slice(0, separator).toLowerCase();
    const servePort = Number(authority.slice(separator + 1));
    if (host !== magicDnsHost) continue;
    if (!Number.isInteger(servePort) || servePort <= 0 || servePort > 65_535) {
      continue;
    }
    if (!isRecord(listener)) continue;
    const handlers = listener.Handlers;
    if (!isRecord(handlers)) continue;
    const port = loopbackProxyPort(handlers['/']);
    if (port === undefined || !wanted.has(port)) continue;
    const tcpListener = tcp[String(servePort)];
    const ownedByStation =
      !unowned.has(`${host}:${servePort}`) &&
      !(isRecord(tcpListener) && 'TCPForward' in tcpListener) &&
      Object.values(handlers).every((handler) => {
        const target = loopbackProxyPort(handler);
        return target !== undefined && wanted.has(target);
      });
    candidates.push({
      origin:
        servePort === 443 ? `https://${host}` : `https://${host}:${servePort}`,
      ownedByStation,
    });
  }
  if (candidates.length === 0) return undefined;
  // Deterministic when several listeners reach the same Station: prefer the
  // default HTTPS port, then the lowest, so the endpoint a device is handed
  // does not depend on object key order.
  candidates.sort(({ origin: left }, { origin: right }) => {
    const leftPort = Number(new URL(left).port || '443');
    const rightPort = Number(new URL(right).port || '443');
    if (leftPort === rightPort) return left.localeCompare(right);
    if (leftPort === 443) return -1;
    if (rightPort === 443) return 1;
    return leftPort - rightPort;
  });
  return candidates;
}

/**
 * The daemon-validated public HTTPS origins that serve one of `localPorts`,
 * ordered deterministically, or `undefined`.
 *
 * Only root (`/`) handlers count: a mapping that serves this Station under a
 * subpath does not make its origin a valid pairing endpoint, because the
 * device would resolve the pairing paths against the origin and miss the
 * prefix. Only mappings on the node's own MagicDNS authority count, so a
 * mapping published for some other host cannot supply the endpoint.
 */
export function parseServePublicOrigins(
  serveJson: string,
  magicDnsHost: string,
  localPorts: readonly number[],
): readonly string[] | undefined {
  return serveOriginCandidates(serveJson, magicDnsHost, localPorts)?.map(
    (candidate) => candidate.origin,
  );
}

/**
 * The subset of {@link parseServePublicOrigins} this Station may treat as its
 * own browser origin: a page or caller presenting it can only have come from
 * this Station, because the daemon serves nothing else there and does not
 * expose it through Funnel. Returns `[]` when none qualifies.
 */
export function parseServeOwnedOrigins(
  serveJson: string,
  magicDnsHost: string,
  localPorts: readonly number[],
): readonly string[] {
  return (serveOriginCandidates(serveJson, magicDnsHost, localPorts) ?? [])
    .filter((candidate) => candidate.ownedByStation)
    .map((candidate) => candidate.origin);
}

/** Use CLI mode even when a Mac starts Station without a shell. */
export function tailscaleCliOptions(
  platform: NodeJS.Platform,
  executable: string,
  timeout: number,
) {
  const env =
    platform === 'darwin' ? trustedTailscaleEnvironment(platform) : undefined;
  // A separate CLI install still needs the caller's search path.
  if (env && executable === 'tailscale') env.PATH = process.env.PATH;
  return {
    env,
    timeout,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
    encoding: 'utf8' as const,
  };
}

/** Bounded, non-throwing invocation of one reviewed Tailscale executable. */
const tailscaleCliExecutor =
  (timeoutMs: number, platform: NodeJS.Platform): TailscaleCliExecutor =>
  (executable, args) =>
    new Promise((resolvePromise) => {
      execFile(
        executable,
        [...args],
        tailscaleCliOptions(platform, executable, timeoutMs),
        (error, stdout) => {
          // An absent CLI, a timeout, and a non-zero exit all mean the same
          // thing to the caller: no origin. `code` is absent for a spawn
          // failure, which `null` distinguishes from a real non-zero exit.
          const code =
            error && typeof (error as { code?: unknown }).code === 'number'
              ? ((error as { code: number }).code satisfies number)
              : error
                ? null
                : 0;
          resolvePromise({
            stdout: stdout ?? '',
            exitCode: code,
            ...(error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))
              ? { unavailable: true }
              : {}),
            ...(error && String(error.code) === 'EACCES'
              ? { notExecutable: true }
              : {}),
          });
        },
      );
    });

/**
 * Bounded, non-throwing CLI discovery. Every executable is an exact reviewed
 * candidate, and only a successful invocation is accepted. This preserves the
 * ordinary PATH install as a fallback when a packaged macOS app cannot invoke
 * its official app-bundle command.
 *
 * `fallThrough: 'unavailable'` is for a command that changes configuration:
 * the next candidate runs only when this one is missing or not executable. A
 * candidate that ran and failed or timed out may already have changed
 * something, so its own result, with its real exit code, is the answer and no
 * other Tailscale install repeats the change.
 */
export function createTailscaleCli(
  input: {
    readonly platform?: NodeJS.Platform;
    readonly execute?: TailscaleCliExecutor;
    /**
     * Bound on one invocation. The default suits a read on a request path;
     * a command that changes Serve configuration may need longer.
     */
    readonly timeoutMs?: number;
    /** Which failures move on to the next candidate (default: any). */
    readonly fallThrough?: 'any-failure' | 'unavailable';
  } = {},
): TailscaleCli {
  const platform = input.platform ?? process.platform;
  const candidates = tailscaleCliExecutableCandidates(platform);
  const execute =
    input.execute ?? tailscaleCliExecutor(input.timeoutMs ?? 2_500, platform);
  const onlyWhenUnavailable = input.fallThrough === 'unavailable';
  return async (args) => {
    let allAbsent = true;
    for (const executable of candidates) {
      try {
        const result = await execute(executable, args);
        if (result.exitCode === 0) return result;
        if (result.unavailable !== true) allAbsent = false;
        if (
          onlyWhenUnavailable &&
          result.unavailable !== true &&
          result.notExecutable !== true
        ) {
          return result;
        }
      } catch {
        allAbsent = false;
        // Whether a throwing executor ran the command is unknown, so a
        // configuration change is not repeated with another install.
        if (onlyWhenUnavailable) return { stdout: '', exitCode: null };
        // Otherwise a malformed executor or failed spawn is indistinguishable
        // from an unavailable candidate at this narrow, fail-closed boundary.
      }
    }
    return {
      stdout: '',
      exitCode: null,
      ...(allAbsent ? { unavailable: true } : {}),
    };
  };
}
