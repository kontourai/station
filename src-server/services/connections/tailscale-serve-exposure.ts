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
 * - A failure never hides a live mapping: when Station cannot confirm or
 *   remove what it made, the refusal carries the address and the command that
 *   removes it by hand.
 *
 * `station environment offer --tailscale`
 * (`packages/cli/src/commands/tailscale-serve.ts`) carries an older
 * implementation of the same provisioning for the CLI. Both should move onto
 * the shared Tailscale binary lookup and Serve-status readers in
 * `@kontourai/station-shared/tailscale` (#6059) once that lands.
 */

import { execFile } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP, isIPv4 } from 'node:net';
import type {
  StationReachability,
  StationReachabilityDetail,
  StationRoute,
  StationTailnetPublishError,
} from '@kontourai/station-contracts/station-routes';
import {
  parseMagicDnsHost,
  parseServeOwnedOrigins,
  TAILSCALE_MACOS_APP_CLI,
} from '@kontourai/station-shared/tailscale';
import { isRecord } from '../../utils/is-record.js';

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
  | {
      readonly state: 'ready';
      readonly host: string;
      /** This node's own Tailscale addresses (`Self.TailscaleIPs`). */
      readonly addresses: readonly string[];
    }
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
  const addresses = Array.isArray(self.TailscaleIPs)
    ? self.TailscaleIPs.filter(
        (address): address is string =>
          typeof address === 'string' && isIP(address) !== 0,
      )
    : [];
  return { state: 'ready', host, addresses };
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

/**
 * Asks the public Station handshake at `origin` which Station answers.
 * `addresses` are this node's own Tailscale IPs: the probe connects to one of
 * them and keeps the MagicDNS name for TLS (SNI and certificate check) and
 * `Host`, so it works on a computer that cannot resolve its own MagicDNS name
 * (`--accept-dns=false`, or another DNS client in charge) while phones can.
 */
export type StationEndpointProbe = (
  origin: string,
  environmentId: string,
  addresses: readonly string[],
) => Promise<'same-station' | 'different-station' | 'unreachable'>;

/** A DNS lookup that answers every name with `address`. */
function pinnedLookup(address: string): LookupFunction {
  const family = isIPv4(address) ? 4 : 6;
  return (_hostname, options, callback) => {
    // Node asks for every address when it races IPv4 and IPv6.
    if (options.all === true) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

/** The handshake answer is a small JSON document; refuse anything larger. */
const PROBE_MAX_BYTES = 64 * 1024;

interface ProbeOptions {
  /** Extra trust anchors; tests use their own CA. Production uses the system's. */
  readonly ca?: string | Buffer;
  /** Overall deadline for the whole probe (connect, TLS, headers, body). */
  readonly timeoutMs?: number;
}

export function createStationEndpointProbe(
  input: ProbeOptions = {},
): StationEndpointProbe {
  return probeDocument(
    input,
    '/.well-known/station/v1',
    (body, environmentId) => {
      const value: unknown = JSON.parse(body);
      return isRecord(value) && value.environmentId === environmentId
        ? 'same-station'
        : 'different-station';
    },
  );
}

/** An API-only proxy can answer the handshake but cannot open an invite.
 * Probe only after the host has admitted this exact account origin. */
export function createStationInvitationProbe(
  input: ProbeOptions = {},
): StationEndpointProbe {
  const identity = createStationEndpointProbe(input);
  const page = probeDocument(input, '/account/join', (body, _id, type) =>
    type?.split(';')[0]?.trim().toLowerCase() === 'text/html' &&
    body.includes('name="station-eager-entry"') &&
    body.includes('id="root"')
      ? 'same-station'
      : 'unreachable',
  );
  const login = probeDocument(
    input,
    '/api/account-auth',
    (body, environmentId) => {
      const value: unknown = JSON.parse(body);
      const data = isRecord(value) ? value.data : undefined;
      return isRecord(data) &&
        data.issuer === `urn:station:local-accounts:${environmentId}` &&
        isRecord(data.login) &&
        data.login.kind === 'username-password'
        ? 'same-station'
        : 'unreachable';
    },
  );
  return async (...args) => {
    const results = await Promise.all([
      identity(...args),
      page(...args),
      login(...args),
    ]);
    return (
      results.find((result) => result !== 'same-station') ?? 'same-station'
    );
  };
}

function probeDocument(
  input: ProbeOptions,
  path: '/.well-known/station/v1' | '/account/join' | '/api/account-auth',
  classify: (
    body: string,
    environmentId: string,
    type: string | undefined,
  ) => Awaited<ReturnType<StationEndpointProbe>>,
): StationEndpointProbe {
  return (origin, environmentId, addresses) =>
    new Promise((resolveProbe) => {
      let url: URL;
      try {
        url = new URL(path, origin);
      } catch {
        resolveProbe('unreachable');
        return;
      }
      if (url.protocol !== 'https:') {
        resolveProbe('unreachable');
        return;
      }
      // IPv4 first: every tailnet node has one, IPv6 may be filtered.
      const pinned =
        addresses.find((address) => isIPv4(address)) ?? addresses[0];
      const timeoutMs = input.timeoutMs ?? 5_000;
      let settled = false;
      // The whole probe, not each idle gap: a server that sends a byte every
      // few seconds would otherwise hold it, and its check slot, forever.
      const deadline = setTimeout(() => {
        settle('unreachable');
        request.destroy();
      }, timeoutMs);
      const settle = (
        answer: 'same-station' | 'different-station' | 'unreachable',
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolveProbe(answer);
      };
      const request = httpsRequest(
        url,
        {
          method: 'GET',
          headers: {
            accept: path === '/account/join' ? 'text/html' : 'application/json',
          },
          // A fresh connection each time: a pooled socket would answer for
          // an address that no longer routes.
          agent: false,
          timeout: timeoutMs,
          ...(pinned ? { lookup: pinnedLookup(pinned) } : {}),
          ...(input.ca ? { ca: input.ca } : {}),
        },
        (response) => {
          const status = response.statusCode ?? 0;
          if (status < 200 || status >= 300) {
            response.resume();
            settle('unreachable');
            return;
          }
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            body += chunk;
            if (body.length > PROBE_MAX_BYTES) {
              settle('unreachable');
              request.destroy();
            }
          });
          response.on('end', () => {
            try {
              settle(
                classify(body, environmentId, response.headers['content-type']),
              );
            } catch {
              settle('unreachable');
            }
          });
          response.on('error', () => settle('unreachable'));
        },
      );
      request.on('timeout', () => request.destroy());
      request.on('error', () => settle('unreachable'));
      request.on('close', () => settle('unreachable'));
      request.end();
    });
}

const probeStationEndpoint = createStationEndpointProbe();

/**
 * Whether a typed address answers as this Station, before Connect a device
 * puts it in a pairing code (#6048). The same handshake probe as publishing:
 * an HTTPS GET of `/.well-known/station/v1` with no credentials, no
 * redirects, a 5-second overall deadline and a 64 KiB cap, answering only which
 * Station (if any) is there. For this node's own MagicDNS name it dials one
 * of the node's Tailscale IPs, as publishing does, because this computer may
 * not resolve its own name while a phone can. Any other name resolves
 * normally. Never throws.
 */
export async function checkStationEndpoint(input: {
  readonly origin: string;
  readonly environmentId: string;
  readonly runner: TailscaleRunner;
  readonly probe?: StationEndpointProbe;
}): Promise<'same-station' | 'different-station' | 'unreachable'> {
  let hostname: string;
  try {
    hostname = new URL(input.origin).hostname.toLowerCase();
  } catch {
    return 'unreachable';
  }
  let addresses: readonly string[] = [];
  if (hostname.endsWith('.ts.net')) {
    try {
      const node = await readNodeState(input.runner);
      if (node.state === 'ready' && node.host === hostname)
        addresses = node.addresses;
    } catch {
      addresses = [];
    }
  }
  try {
    return await (input.probe ?? probeStationEndpoint)(
      input.origin,
      input.environmentId,
      addresses,
    );
  } catch {
    return 'unreachable';
  }
}

/** HTTPS ports tried in order: the default, then Tailscale's usual second. */
const TAILNET_PUBLISH_PORTS: readonly number[] = [
  443,
  8443,
  ...Array.from({ length: 20 }, (_, index) => 8444 + index),
];

type TailnetExposureFailure = {
  readonly ok: false;
  readonly error: StationTailnetPublishError;
  readonly detail?: StationReachabilityDetail;
  /** Set when the address may still be shared: what to remove, and how. */
  readonly origin?: string;
  readonly teardown?: string;
};

type TailnetPublishOutcome =
  | { readonly ok: true; readonly origin: string; readonly configured: boolean }
  | TailnetExposureFailure;

/** The command that removes the Serve listener on `port` by hand. */
function teardownCommand(port: number): string {
  return `tailscale serve --https=${port} off`;
}

/** A failure that leaves `origin` shared; the operator is told how to undo it. */
function stillShared(
  error: 'serve_unverified' | 'remove_failed',
  origin: string,
): TailnetExposureFailure {
  return {
    ok: false,
    error,
    origin,
    teardown: teardownCommand(portOf(origin)),
  };
}

/** Serve status reads after a change: one, then retries this far apart. */
const STATUS_CONFIRM_ATTEMPTS = 3;
const STATUS_CONFIRM_DELAY_MS = 500;

/** Whether any handler on `host:port` forwards to this Station's API port. */
function proxiesTo(
  serveJson: string,
  host: string,
  port: number,
  apiPort: number,
): boolean {
  try {
    const serve = JSON.parse(serveJson) as unknown;
    if (!isRecord(serve) || !isRecord(serve.Web)) return false;
    const listener = serve.Web[`${host}:${port}`];
    if (!isRecord(listener) || !isRecord(listener.Handlers)) return false;
    return Object.values(listener.Handlers).some((handler) => {
      if (!isRecord(handler) || typeof handler.Proxy !== 'string') return false;
      try {
        const target = new URL(handler.Proxy);
        return (
          ['127.0.0.1', 'localhost'].includes(target.hostname) &&
          Number(target.port) === apiPort
        );
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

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
    if (
      (await probe(origin, input.environmentId, node.addresses)) ===
      'same-station'
    )
      return { ok: true, origin, configured: false };
  }

  const used = serveListenerPorts(serve.stdout);
  if (!used) return { ok: false, error: 'serve_failed' };
  const port = (input.ports ?? TAILNET_PUBLISH_PORTS).find(
    (candidate) => !used.has(candidate),
  );
  if (port === undefined) return { ok: false, error: 'no_free_port' };
  const origin = originFor(node.host, port);

  // The reuse probes above can take seconds, and another Station on this
  // computer may have published meanwhile: read Serve again right before
  // writing, and refuse rather than overwrite a port that is no longer free.
  const latest = await input.runner(['serve', 'status', '--json']);
  if (latest.exitCode !== 0) return { ok: false, error: 'serve_failed' };
  const stillFree = serveListenerPorts(latest.stdout);
  if (!stillFree) return { ok: false, error: 'serve_failed' };
  if (stillFree.has(port)) return { ok: false, error: 'port_taken' };

  const configured = await input.runner([
    'serve',
    '--bg',
    `--https=${port}`,
    `http://127.0.0.1:${input.apiPort}`,
  ]);
  if (configured.exitCode !== 0) return { ok: false, error: 'serve_failed' };

  // Confirm the listener now on that port is the one just made, so a
  // concurrent change by someone else is never adopted or later removed. A
  // status read can fail transiently right after a change; retry it before
  // giving up, and never report "nothing happened" while the mapping may be
  // live.
  const interval = input.probeIntervalMs ?? 1_500;
  let after: TailscaleRunResult | undefined;
  for (let attempt = 0; attempt < STATUS_CONFIRM_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(STATUS_CONFIRM_DELAY_MS);
    const read = await input.runner(['serve', 'status', '--json']);
    if (read.exitCode === 0) {
      after = read;
      break;
    }
  }
  if (!after) return stillShared('serve_unverified', origin);
  if (
    !ownedStationServeOrigins(after.stdout, node.host, input.apiPort).includes(
      origin,
    )
  ) {
    // Something other than exactly this mapping is on the port now. If it
    // still forwards to this Station (someone added a handler or Funnel), the
    // address may be shared: say so rather than remove what is not ours.
    return proxiesTo(after.stdout, node.host, port, input.apiPort)
      ? stillShared('serve_unverified', origin)
      : { ok: false, error: 'serve_failed' };
  }

  const deadline = now() + (input.probeDeadlineMs ?? 45_000);
  for (;;) {
    const answer = await probe(origin, input.environmentId, node.addresses);
    if (answer === 'same-station')
      return { ok: true, origin, configured: true };
    if (answer === 'different-station' || now() + interval > deadline) {
      const removed = await input.runner(['serve', `--https=${port}`, 'off']);
      if (removed.exitCode !== 0) return stillShared('remove_failed', origin);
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
}): Promise<{ readonly ok: true } | TailnetExposureFailure> {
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
    : stillShared('remove_failed', input.origin);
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
