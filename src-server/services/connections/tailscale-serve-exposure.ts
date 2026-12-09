/**
 * Making this Station reachable from a phone in one step (#6048 slice 3).
 *
 * A pairing code carries a secret, so it may only name an HTTPS address
 * another device can reach. The desktop sidecar listens on `127.0.0.1` only,
 * so on a default install there is no such address until someone points
 * Tailscale Serve at it. This module says why no address exists
 * ({@link diagnoseStationReachability}) and, on the operator's request, sets
 * up the one Serve mapping that fixes it ({@link publishStationOnTailnet}).
 *
 * Rules the mapping keeps:
 * - It never changes a Serve listener this Station does not own: it picks
 *   the first HTTPS port nothing on this node uses (443, then 8443, 8444, …),
 *   and reuses a mapping only when every handler there already proxies to
 *   this Station's API port.
 * - It never turns on Funnel. Serve publishes to the tailnet only.
 * - It is advertised only after `/.well-known/station/v1` at the new address
 *   answers with this Station's environment id. Any other answer removes the
 *   mapping again.
 * - Removal ({@link unpublishStationFromTailnet}) touches only a listener
 *   that serves this Station alone.
 *
 * `station environment offer --tailscale`
 * (`packages/cli/src/commands/tailscale-serve.ts`) carries an older
 * implementation of the same provisioning for the CLI; the two should be
 * consolidated onto this module.
 */

import { execFile } from 'node:child_process';
import type {
  StationReachability,
  StationReachabilityDetail,
  StationRoute,
  StationTailnetPublishError,
} from '@kontourai/station-contracts/station-routes';
import { isRecord } from '../../utils/is-record.js';
import {
  parseMagicDnsHost,
  parseServeOwnedOrigins,
  TAILSCALE_MACOS_APP_CLI,
} from '../tailscale/public-ingress-origin.js';

export interface TailscaleRunResult {
  readonly stdout: string;
  readonly stderr: string;
  /** `null` when the command could not be run or timed out. */
  readonly exitCode: number | null;
  /** True only when no Tailscale executable exists. */
  readonly unavailable?: boolean;
}

export type TailscaleRunner = (
  args: readonly string[],
) => Promise<TailscaleRunResult>;

type TailscaleExecutor = (
  executable: string,
  args: readonly string[],
) => Promise<TailscaleRunResult>;

const executeTailscale =
  (timeoutMs: number): TailscaleExecutor =>
  (executable, args) =>
    new Promise((resolvePromise) => {
      execFile(
        executable,
        [...args],
        {
          timeout: timeoutMs,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          const code =
            error && typeof (error as { code?: unknown }).code === 'number'
              ? (error as { code: number }).code
              : error
                ? null
                : 0;
          resolvePromise({
            stdout: stdout ?? '',
            stderr: stderr ?? '',
            exitCode: code,
            ...(error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))
              ? { unavailable: true }
              : {}),
          });
        },
      );
    });

/**
 * Runs Tailscale's own command: the macOS app bundle's first (a GUI-launched
 * desktop app has no shell PATH), then `tailscale` on PATH. Each candidate is
 * a fixed, reviewed name, never a value from a request. A candidate that
 * exists but fails is followed by the next, as the read-only resolver does,
 * because a sandboxed app may be unable to run the bundle's command; the
 * Serve commands used here are idempotent, so running one twice is safe.
 */
export function createTailscaleRunner(
  input: {
    readonly platform?: NodeJS.Platform;
    readonly execute?: TailscaleExecutor;
    readonly timeoutMs?: number;
  } = {},
): TailscaleRunner {
  const platform = input.platform ?? process.platform;
  const candidates =
    platform === 'darwin'
      ? [TAILSCALE_MACOS_APP_CLI, 'tailscale']
      : ['tailscale'];
  const execute = input.execute ?? executeTailscale(input.timeoutMs ?? 15_000);
  return async (args) => {
    // The failure reported is the first one from an executable that exists;
    // `unavailable` only when none does.
    let failure: TailscaleRunResult | undefined;
    for (const executable of candidates) {
      let result: TailscaleRunResult;
      try {
        result = await execute(executable, args);
      } catch {
        result = { stdout: '', stderr: '', exitCode: null };
      }
      if (result.exitCode === 0) return result;
      if (result.unavailable !== true) failure ??= result;
    }
    return (
      failure ?? { stdout: '', stderr: '', exitCode: null, unavailable: true }
    );
  };
}

/** This node's Tailscale state, as far as reaching it over HTTPS goes. */
type TailscaleNodeState =
  | { readonly state: 'ready'; readonly host: string }
  | { readonly state: StationReachabilityDetail; readonly host?: string };

/**
 * Reads `tailscale status --json`. Ready means signed in and running, with a
 * MagicDNS `*.ts.net` name that HTTPS certificates cover: what `tailscale
 * serve --https` needs.
 */
export function parseTailscaleNodeState(
  statusJson: string,
): TailscaleNodeState {
  let status: unknown;
  try {
    status = JSON.parse(statusJson);
  } catch {
    return { state: 'stopped' };
  }
  if (!isRecord(status)) return { state: 'stopped' };
  const backend = status.BackendState;
  if (
    backend === 'NeedsLogin' ||
    backend === 'NeedsMachineAuth' ||
    backend === 'NoState'
  )
    return { state: 'signed-out' };
  if (backend !== undefined && backend !== 'Running')
    return { state: 'stopped' };
  const self = status.Self;
  if (!isRecord(self) || self.Online === false) return { state: 'stopped' };
  const tailnet = status.CurrentTailnet;
  if (isRecord(tailnet) && tailnet.MagicDNSEnabled === false)
    return { state: 'magicdns-off' };
  const host = parseMagicDnsHost(statusJson);
  if (!host) return { state: 'magicdns-off' };
  const certDomains = status.CertDomains;
  if (
    !Array.isArray(certDomains) ||
    !certDomains.some(
      (domain) =>
        typeof domain === 'string' &&
        domain.replace(/\.$/, '').toLowerCase() === host,
    )
  )
    return { state: 'https-off', host };
  return { state: 'ready', host };
}

async function readNodeState(
  runner: TailscaleRunner,
): Promise<TailscaleNodeState> {
  const status = await runner(['status', '--json']);
  if (status.unavailable === true) return { state: 'not-installed' };
  // A signed-out node still prints its status, with a non-zero exit on some
  // versions; read it before giving up.
  if (status.exitCode !== 0 && !status.stdout.trim())
    return { state: 'stopped' };
  return parseTailscaleNodeState(status.stdout);
}

function listenerPort(authority: string): number | undefined {
  const separator = authority.lastIndexOf(':');
  const value = separator < 0 ? authority : authority.slice(separator + 1);
  if (!/^\d{1,5}$/.test(value)) return undefined;
  const port = Number(value);
  return port > 0 && port < 65_536 ? port : undefined;
}

/**
 * Every port this node's Serve configuration already listens on, in any
 * form: HTTPS/HTTP web listeners, raw TCP forwards, Funnel, and foreground
 * sessions. `undefined` when the configuration has a shape this cannot read,
 * so the caller refuses rather than guesses which ports are free.
 */
export function serveListenerPorts(serveJson: string): Set<number> | undefined {
  // `tailscale serve status --json` prints `{}` (or nothing) when unset.
  if (!serveJson.trim()) return new Set();
  let serve: unknown;
  try {
    serve = JSON.parse(serveJson);
  } catch {
    return undefined;
  }
  if (serve === null) return new Set();
  if (!isRecord(serve)) return undefined;
  const ports = new Set<number>();
  const collect = (config: Record<string, unknown>): boolean => {
    for (const [key, section] of Object.entries(config)) {
      if (key === 'TCP' || key === 'Web' || key === 'AllowFunnel') {
        if (!isRecord(section)) return false;
        for (const authority of Object.keys(section)) {
          const port = listenerPort(authority);
          if (port === undefined) return false;
          ports.add(port);
        }
      } else if (key === 'Foreground') {
        if (!isRecord(section)) return false;
        for (const session of Object.values(section)) {
          if (!isRecord(session) || !collect(session)) return false;
        }
      }
      // Other keys (`ETag`, `Services` on their own VIP addresses) do not
      // occupy a port on this node's MagicDNS name.
    }
    return true;
  };
  return collect(serve) ? ports : undefined;
}

/** Whether any Serve web listener exists on this node's MagicDNS name. */
function hasWebListenerOn(serveJson: string, host: string): boolean {
  try {
    const serve = JSON.parse(serveJson) as unknown;
    if (!isRecord(serve) || !isRecord(serve.Web)) return false;
    return Object.keys(serve.Web).some((authority) =>
      authority.toLowerCase().startsWith(`${host}:`),
    );
  } catch {
    return false;
  }
}

/**
 * Origins whose Serve listener proxies only to this Station's API port, with
 * no Funnel, raw TCP forward or foreground override: the ones this Station
 * may reuse or remove.
 */
function ownedStationServeOrigins(
  serveJson: string,
  host: string,
  apiPort: number,
): readonly string[] {
  return parseServeOwnedOrigins(serveJson, host, [apiPort]);
}

function isPhoneReachableHttps(route: StationRoute): boolean {
  try {
    const url = new URL(route.url);
    return (
      url.protocol === 'https:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

type StationReachabilityDiagnosis = Omit<
  StationReachability,
  'canPublish' | 'managedPolicy'
>;

/**
 * Why a phone can or cannot reach this Station. `routes` is this Station's
 * own routes answer (`GET /api/system/routes`); `loopbackOnly` is whether its
 * API listener accepts connections from this computer only.
 */
export async function diagnoseStationReachability(input: {
  readonly runner: TailscaleRunner;
  readonly routes: readonly StationRoute[];
  readonly loopbackOnly: boolean;
  readonly apiPort: number;
}): Promise<StationReachabilityDiagnosis> {
  const listener: StationReachability['listener'] = input.loopbackOnly
    ? 'loopback'
    : 'network';
  const node = await readNodeState(input.runner);
  let published: readonly string[] = [];
  let serveJson: string | undefined;
  if (node.state === 'ready') {
    const serve = await input.runner(['serve', 'status', '--json']);
    if (serve.exitCode === 0) {
      serveJson = serve.stdout;
      published = ownedStationServeOrigins(serveJson, node.host, input.apiPort);
    }
  }
  const base: Pick<
    StationReachabilityDiagnosis,
    'listener' | 'tailnetHost' | 'published'
  > = {
    listener,
    ...(node.host ? { tailnetHost: node.host } : {}),
    published: [...published],
  };
  if (input.routes.some(isPhoneReachableHttps) || published.length > 0)
    return { code: 'reachable', ...base };
  if (node.state === 'ready') {
    return {
      code:
        serveJson && hasWebListenerOn(serveJson, node.host)
          ? 'serve-elsewhere'
          : 'not-published',
      ...base,
    };
  }
  if (node.state === 'magicdns-off' || node.state === 'https-off')
    return { code: 'magicdns-off', detail: node.state, ...base };
  const lanHttp = input.routes.some(
    (route) => route.kind === 'lan' && route.url.startsWith('http:'),
  );
  return {
    code: lanHttp ? 'lan-http-only' : 'no-tailscale',
    detail: node.state,
    ...base,
  };
}

export type StationEndpointProbe = (
  origin: string,
  environmentId: string,
) => Promise<'same-station' | 'different-station' | 'unreachable'>;

/** Asks the public Station handshake at `origin` which Station answers. */
const probeStationEndpoint: StationEndpointProbe = async (
  origin,
  environmentId,
) => {
  try {
    const response = await fetch(`${origin}/.well-known/station/v1`, {
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return 'unreachable';
    const value = (await response.json()) as { environmentId?: unknown };
    return value.environmentId === environmentId
      ? 'same-station'
      : 'different-station';
  } catch {
    return 'unreachable';
  }
};

/** HTTPS ports tried in order: the default, then Tailscale's usual second. */
const TAILNET_PUBLISH_PORTS: readonly number[] = [
  443,
  8443,
  ...Array.from({ length: 20 }, (_, index) => 8444 + index),
];

type TailnetPublishOutcome =
  | { readonly ok: true; readonly origin: string; readonly configured: boolean }
  | {
      readonly ok: false;
      readonly error: StationTailnetPublishError;
      readonly detail?: StationReachabilityDetail;
    };

function originFor(host: string, port: number): string {
  return port === 443 ? `https://${host}` : `https://${host}:${port}`;
}

function portOf(origin: string): number {
  return Number(new URL(origin).port || '443');
}

/**
 * Points Tailscale Serve at this Station's API listener on the first free
 * HTTPS port, then proves the address answers as this Station. See the module
 * comment for what it never touches.
 */
export async function publishStationOnTailnet(input: {
  readonly runner: TailscaleRunner;
  readonly apiPort: number;
  readonly environmentId: string;
  readonly probe?: StationEndpointProbe;
  readonly ports?: readonly number[];
  /** How long a new address may take to answer (certificate issue included). */
  readonly probeDeadlineMs?: number;
  readonly probeIntervalMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}): Promise<TailnetPublishOutcome> {
  if (!Number.isInteger(input.apiPort) || input.apiPort <= 0)
    return { ok: false, error: 'serve_failed' };
  const probe = input.probe ?? probeStationEndpoint;
  const now = input.now ?? (() => performance.now());
  const sleep =
    input.sleep ??
    ((ms: number) =>
      new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms)));
  const node = await readNodeState(input.runner);
  if (node.state !== 'ready') {
    return {
      ok: false,
      error:
        node.state === 'magicdns-off' || node.state === 'https-off'
          ? 'magicdns_off'
          : 'tailscale_unavailable',
      detail: node.state,
    };
  }
  const serve = await input.runner(['serve', 'status', '--json']);
  if (serve.exitCode !== 0) return { ok: false, error: 'serve_failed' };

  // A mapping already serving only this Station is reused, once it answers.
  for (const origin of ownedStationServeOrigins(
    serve.stdout,
    node.host,
    input.apiPort,
  )) {
    if ((await probe(origin, input.environmentId)) === 'same-station')
      return { ok: true, origin, configured: false };
  }

  const used = serveListenerPorts(serve.stdout);
  if (!used) return { ok: false, error: 'serve_failed' };
  const port = (input.ports ?? TAILNET_PUBLISH_PORTS).find(
    (candidate) => !used.has(candidate),
  );
  if (port === undefined) return { ok: false, error: 'no_free_port' };
  const origin = originFor(node.host, port);
  const configured = await input.runner([
    'serve',
    '--bg',
    `--https=${port}`,
    `http://127.0.0.1:${input.apiPort}`,
  ]);
  if (configured.exitCode !== 0) return { ok: false, error: 'serve_failed' };

  // Confirm the listener now on that port is the one just made, so a
  // concurrent change by someone else is never adopted or later removed.
  const after = await input.runner(['serve', 'status', '--json']);
  if (
    after.exitCode !== 0 ||
    !ownedStationServeOrigins(after.stdout, node.host, input.apiPort).includes(
      origin,
    )
  )
    return { ok: false, error: 'serve_failed' };

  const deadline = now() + (input.probeDeadlineMs ?? 45_000);
  const interval = input.probeIntervalMs ?? 1_500;
  for (;;) {
    const answer = await probe(origin, input.environmentId);
    if (answer === 'same-station')
      return { ok: true, origin, configured: true };
    if (answer === 'different-station' || now() + interval > deadline) {
      await input.runner(['serve', `--https=${port}`, 'off']);
      return {
        ok: false,
        error:
          answer === 'different-station'
            ? 'probe_mismatch'
            : 'probe_unreachable',
      };
    }
    await sleep(interval);
  }
}

/**
 * Removes a Serve listener that serves this Station alone. Anything else at
 * `origin` (another app, a shared listener, Funnel) is refused untouched.
 */
export async function unpublishStationFromTailnet(input: {
  readonly runner: TailscaleRunner;
  readonly apiPort: number;
  readonly origin: string;
}): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly error: StationTailnetPublishError }
> {
  const node = await readNodeState(input.runner);
  if (node.state !== 'ready')
    return { ok: false, error: 'tailscale_unavailable' };
  const serve = await input.runner(['serve', 'status', '--json']);
  if (serve.exitCode !== 0) return { ok: false, error: 'serve_failed' };
  if (
    !ownedStationServeOrigins(serve.stdout, node.host, input.apiPort).includes(
      input.origin,
    )
  )
    return { ok: false, error: 'not_owned' };
  const removed = await input.runner([
    'serve',
    `--https=${portOf(input.origin)}`,
    'off',
  ]);
  return removed.exitCode === 0
    ? { ok: true }
    : { ok: false, error: 'serve_failed' };
}

/**
 * Serializes publish and removal in this process, so two clicks cannot both
 * pick the same free port or remove a listener the other just verified.
 */
export function createTailnetExposureQueue(): <T>(
  operation: () => Promise<T>,
) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (operation) => {
    const next = tail.then(operation, operation);
    tail = next.catch(() => undefined);
    return next;
  };
}
