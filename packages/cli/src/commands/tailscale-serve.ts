import type { loadInstalledManagedPolicy } from '@kontourai/station-shared/managed-policy';
import {
  createTailscaleCli,
  parseServeOwnedOrigins,
  type TailscaleCliExecutor,
} from '@kontourai/station-shared/tailscale';
import { assertInstalledPolicyAllowsRemoteClients } from './managed-remote-clients.js';

const TAILSCALE_COMMAND_TIMEOUT_MS = 10_000;
const TAILSCALE_PROBE_TIMEOUT_MS = 5_000;

/**
 * HTTPS Serve ports an offer without `--tailscale-serve-port` may take, in
 * order. 443 gives the plain MagicDNS origin; the rest are tried only when an
 * earlier one already serves something that is not this Station.
 */
export const AUTO_TAILSCALE_SERVE_PORTS = [443, 8443, 8444, 8445, 10000];

export interface TailscaleCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /**
   * True when no Tailscale executable exists at all. When omitted, a `null`
   * exit code is read as unavailable.
   */
  unavailable?: boolean;
}

export type TailscaleCommand = (
  args: readonly string[],
) => Promise<TailscaleCommandResult>;

export type TailscaleEndpointProbe = (
  endpoint: string,
  environmentId: string,
) => Promise<'same-station' | 'different-station' | 'unreachable'>;

export interface TailscaleOfferDependencies {
  command?: TailscaleCommand;
  probe?: TailscaleEndpointProbe;
  /** Test seam for the installed managed policy (#4519). */
  loadManagedPolicy?: typeof loadInstalledManagedPolicy;
}

export interface TailscaleOfferEndpoint {
  endpoint: string;
  /** True only when this invocation changed the HTTPS Serve mapping. */
  configured: boolean;
  /**
   * Why an offer without `--tailscale-serve-port` used a port other than
   * 443, for the operator. Absent when it used 443 or the port was given.
   */
  note?: string;
}

/**
 * The Tailscale commands an offer runs, finding the executable the way the
 * server does (`@kontourai/station-shared/tailscale`): on macOS the Tailscale
 * app bundle first, so a CLI with no Tailscale on PATH still finds it, then
 * `tailscale` on PATH. A read falls back to the next install on any failure;
 * a configuration change (`serve --bg`) falls back only when an install is
 * missing or not executable, so a failed or timed-out change is never
 * repeated through another install and its own exit code is reported.
 */
export function createTailscaleCommand(
  input: { platform?: NodeJS.Platform; execute?: TailscaleCliExecutor } = {},
): TailscaleCommand {
  const shared = {
    timeoutMs: TAILSCALE_COMMAND_TIMEOUT_MS,
    ...(input.platform ? { platform: input.platform } : {}),
    ...(input.execute ? { execute: input.execute } : {}),
  };
  const read = createTailscaleCli(shared);
  const change = createTailscaleCli({ ...shared, fallThrough: 'unavailable' });
  return async (args) => {
    const readsOnly = args.at(-1) === '--json';
    const result = await (readsOnly ? read : change)(args);
    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: '',
      unavailable: result.unavailable === true,
    };
  };
}

const runTailscale = createTailscaleCommand();

async function probeTailscaleEndpoint(
  endpoint: string,
  environmentId: string,
): Promise<'same-station' | 'different-station' | 'unreachable'> {
  try {
    const response = await fetch(`${endpoint}/.well-known/station/v1`, {
      redirect: 'error',
      signal: AbortSignal.timeout(TAILSCALE_PROBE_TIMEOUT_MS),
    });
    if (!response.ok) return 'unreachable';
    const value = (await response.json()) as { environmentId?: unknown };
    return value.environmentId === environmentId
      ? 'same-station'
      : 'different-station';
  } catch {
    return 'unreachable';
  }
}

function parseJson(value: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(
      `Tailscale returned invalid ${label} JSON. Refusing to publish a pairing endpoint.`,
    );
  }
}

function magicDnsOrigin(statusJson: string): string {
  const status = parseJson(statusJson, 'status');
  const self = status.Self;
  if (!self || typeof self !== 'object' || Array.isArray(self)) {
    throw new Error(
      'Tailscale status has no local machine identity. Start and connect tailscaled first.',
    );
  }
  const dnsName = (self as { DNSName?: unknown }).DNSName;
  if (typeof dnsName !== 'string') {
    throw new Error(
      'Tailscale MagicDNS is unavailable for this machine. Enable MagicDNS or offer without --tailscale.',
    );
  }
  const hostname = dnsName.replace(/\.$/, '').toLowerCase();
  if (
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      hostname,
    ) ||
    !hostname.endsWith('.ts.net')
  ) {
    throw new Error(
      'Tailscale returned an invalid MagicDNS name. Refusing to publish a pairing endpoint.',
    );
  }
  if ((self as { Online?: unknown }).Online === false) {
    throw new Error(
      'Tailscale is not online for this machine. Connect tailscaled, then rerun the offer.',
    );
  }
  return `https://${hostname}`;
}

type ServeMapping =
  | { kind: 'none' }
  | { kind: 'proxy'; proxy: string }
  | { kind: 'foreign' };

function expectedWebListener(origin: string, servePort: number): string {
  return `${new URL(origin).hostname}:${servePort}`;
}

function rootProxy(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const handlers = (value as { Handlers?: unknown }).Handlers;
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
    return undefined;
  }
  const handlerEntries = Object.entries(handlers as Record<string, unknown>);
  if (handlerEntries.length !== 1 || handlerEntries[0]?.[0] !== '/') {
    return undefined;
  }
  const root = handlerEntries[0][1];
  if (!root || typeof root !== 'object' || Array.isArray(root))
    return undefined;
  const rootEntries = Object.entries(root as Record<string, unknown>);
  if (rootEntries.length !== 1 || rootEntries[0]?.[0] !== 'Proxy') {
    return undefined;
  }
  const proxy = rootEntries[0][1];
  return typeof proxy === 'string' ? proxy : undefined;
}

function httpsTcpCompanion(
  tcp: unknown,
  servePort: number,
): 'absent' | 'canonical' | 'foreign' {
  if (tcp === undefined) return 'absent';
  if (!tcp || typeof tcp !== 'object' || Array.isArray(tcp)) return 'foreign';
  const key = String(servePort);
  if (!Object.hasOwn(tcp, key)) return 'absent';
  const listener = (tcp as Record<string, unknown>)[key];
  if (!listener || typeof listener !== 'object' || Array.isArray(listener)) {
    return 'foreign';
  }
  const entries = Object.entries(listener as Record<string, unknown>);
  return entries.length === 1 &&
    entries[0]?.[0] === 'HTTPS' &&
    entries[0][1] === true
    ? 'canonical'
    : 'foreign';
}

function httpsServeMapping(
  serveJson: string,
  origin: string,
  servePort: number,
): ServeMapping {
  const status = parseJson(serveJson, 'Serve status');
  const tcpCompanion = httpsTcpCompanion(status.TCP, servePort);
  const listener = expectedWebListener(origin, servePort);
  const funnel = status.AllowFunnel;
  if (funnel !== undefined) {
    if (!funnel || typeof funnel !== 'object' || Array.isArray(funnel)) {
      return { kind: 'foreign' };
    }
    const funnelEntries = Object.entries(
      funnel as Record<string, unknown>,
    ).filter(([name]) => name.toLowerCase() === listener.toLowerCase());
    if (
      funnelEntries.length > 1 ||
      (funnelEntries.length === 1 && funnelEntries[0]?.[1] !== false)
    ) {
      return { kind: 'foreign' };
    }
  }
  const web = status.Web;
  if (web === undefined) {
    return tcpCompanion === 'absent' ? { kind: 'none' } : { kind: 'foreign' };
  }
  if (!web || typeof web !== 'object' || Array.isArray(web)) {
    return { kind: 'foreign' };
  }
  const entries = Object.entries(web as Record<string, unknown>);
  if (entries.length === 0) {
    return tcpCompanion === 'absent' ? { kind: 'none' } : { kind: 'foreign' };
  }
  const matchingEntries = entries.filter(
    ([name]) => name.toLowerCase() === listener.toLowerCase(),
  );
  // Other HTTPS listeners belong to other channels/uses. Inspect only the
  // requested port; an untouched 443 mapping must not block an 8444 offer.
  if (matchingEntries.length === 0) {
    return tcpCompanion === 'absent' ? { kind: 'none' } : { kind: 'foreign' };
  }
  if (matchingEntries.length !== 1) return { kind: 'foreign' };
  if (tcpCompanion === 'foreign') return { kind: 'foreign' };
  const selected = matchingEntries[0]?.[1];
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) {
    return { kind: 'foreign' };
  }
  const proxy = rootProxy(selected);
  return proxy ? { kind: 'proxy', proxy } : { kind: 'foreign' };
}

function isExpectedProxy(proxy: string, localApiBase: string): boolean {
  try {
    const actual = new URL(proxy);
    const expected = new URL(localApiBase);
    return (
      actual.protocol === 'http:' &&
      actual.protocol === expected.protocol &&
      actual.hostname === expected.hostname &&
      actual.port === expected.port &&
      (actual.pathname === '/' || actual.pathname === '') &&
      !actual.search &&
      !actual.hash
    );
  } catch {
    return false;
  }
}

function tailscaleFailure(
  action: string,
  result: TailscaleCommandResult,
): Error {
  const unavailable =
    result.unavailable === true ||
    (result.exitCode === null && result.unavailable === undefined);
  return new Error(
    unavailable
      ? `Tailscale CLI is unavailable while trying to ${action}. Install Tailscale (on macOS, the Tailscale app in /Applications), or put \`tailscale\` on PATH.`
      : `Tailscale could not ${action}${typeof result.exitCode === 'number' ? ` (exit code ${result.exitCode})` : ''}. Check that tailscaled is running and authenticated, then rerun the offer.`,
  );
}

type ServePortDecision =
  | { kind: 'keep'; endpoint: string }
  | { kind: 'publish'; endpoint: string }
  | { kind: 'refuse'; endpoint: string; reason: string };

/**
 * Whether one HTTPS Serve port can carry this Station's pairing endpoint. It
 * never decides to overwrite an occupied listener unless the live MagicDNS
 * endpoint proves it already serves this Station; an unreachable
 * foreign-looking mapping is a refusal, not an invitation to clobber it.
 */
async function decideServePort(input: {
  serveJson: string;
  origin: string;
  servePort: number;
  localApiBase: string;
  environmentId: string;
  probe: TailscaleEndpointProbe;
}): Promise<ServePortDecision> {
  const { origin, servePort } = input;
  const endpoint = servePort === 443 ? origin : `${origin}:${servePort}`;
  const mapping = httpsServeMapping(input.serveJson, origin, servePort);
  const reachability = await input.probe(endpoint, input.environmentId);

  if (reachability === 'different-station') {
    return {
      kind: 'refuse',
      endpoint,
      reason: `The MagicDNS endpoint ${endpoint} reaches a different Station environment. Refusing to overwrite its HTTPS Serve mapping.`,
    };
  }
  if (mapping.kind === 'foreign') {
    return {
      kind: 'refuse',
      endpoint,
      reason: `Tailscale HTTPS Serve on ${endpoint} already has a foreign or unrecognized mapping. Refusing to overwrite it; inspect with \`tailscale serve status --json\`.`,
    };
  }
  if (mapping.kind === 'proxy') {
    if (reachability === 'same-station') {
      // The live identity handshake through the public origin is the
      // STRONGER proof, and it must be consulted before port equality: a
      // Serve mapping that fronts the UI listener (which proxies API routes)
      // answers as this exact Station while pointing at a different loopback
      // port. Refusing it on port mismatch rejected healthy publications and
      // pushed operators to swap a working UI mapping over to the bare API —
      // replacing the browser publication with a narrower one (#2284). A
      // proven-identical Station keeps its mapping untouched.
      return { kind: 'keep', endpoint };
    }
    if (!isExpectedProxy(mapping.proxy, input.localApiBase)) {
      return {
        kind: 'refuse',
        endpoint,
        reason: `Tailscale HTTPS Serve on ${endpoint} is not provably this Station. Refusing to overwrite it; inspect with \`tailscale serve status --json\`.`,
      };
    }
    // An unreachable listener is repairable only after the configured proxy
    // independently proves it already targets this exact Station loopback.
    // Re-running the idempotent command can then restore reachability without
    // clobbering a foreign local service.
  }
  return { kind: 'publish', endpoint };
}

/**
 * The ports an offer without `--tailscale-serve-port` tries, in order: every
 * Serve address the server would already admit as this Station's own (the
 * shared ownership rule, so the reused address is one Station accepts as its
 * Origin), then {@link AUTO_TAILSCALE_SERVE_PORTS}.
 */
function automaticServePorts(
  serveJson: string,
  origin: string,
  localApiBase: string,
): number[] {
  const localPort = Number(new URL(localApiBase).port);
  const owned = parseServeOwnedOrigins(serveJson, new URL(origin).hostname, [
    localPort,
  ]).map((owned) => Number(new URL(owned).port || '443'));
  return [...new Set([...owned, ...AUTO_TAILSCALE_SERVE_PORTS])];
}

/** `HTTPS port 443` or `HTTPS ports 443, 8443 and 8444`. */
function portList(ports: readonly number[]): string {
  if (ports.length === 1) return `HTTPS port ${ports[0]}`;
  return `HTTPS ports ${ports.slice(0, -1).join(', ')} and ${ports.at(-1)}`;
}

/**
 * Establishes the narrow Tailscale Serve mapping used by pairing. With an
 * explicit `servePort` only that port is considered and any refusal stands.
 * Without one, an address that already serves this Station is reused, and
 * otherwise the first of {@link AUTO_TAILSCALE_SERVE_PORTS} that is free (or
 * already this Station's) is used, so another app on 443 no longer blocks the
 * offer. No occupied listener is ever overwritten.
 */
export async function resolveTailscaleOfferEndpoint(input: {
  localApiBase: string;
  environmentId: string;
  servePort?: number;
  dependencies?: TailscaleOfferDependencies;
}): Promise<TailscaleOfferEndpoint> {
  // #4519: before anything touches Tailscale's configuration.
  assertInstalledPolicyAllowsRemoteClients(
    'set up Tailscale Serve',
    input.dependencies?.loadManagedPolicy,
  );
  const local = new URL(input.localApiBase);
  if (
    local.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(local.hostname) ||
    !local.port
  ) {
    throw new Error(
      'Tailscale pairing requires a live loopback Station API with an explicit port.',
    );
  }
  const explicitPort = input.servePort;
  if (
    explicitPort !== undefined &&
    (!Number.isInteger(explicitPort) ||
      explicitPort < 1 ||
      explicitPort > 65535)
  ) {
    throw new Error(
      'Tailscale Serve port must be an integer from 1 through 65535.',
    );
  }
  const command = input.dependencies?.command ?? runTailscale;
  const probe = input.dependencies?.probe ?? probeTailscaleEndpoint;
  const status = await command(['status', '--json']);
  if (status.exitCode !== 0)
    throw tailscaleFailure('read Tailscale status', status);
  const origin = magicDnsOrigin(status.stdout);

  const serve = await command(['serve', 'status', '--json']);
  if (serve.exitCode !== 0) {
    throw tailscaleFailure('read the HTTPS Serve configuration', serve);
  }
  const decide = (servePort: number) =>
    decideServePort({
      serveJson: serve.stdout,
      origin,
      servePort,
      localApiBase: input.localApiBase,
      environmentId: input.environmentId,
      probe,
    });

  let servePort: number;
  let decision: ServePortDecision;
  let note: string | undefined;
  if (explicitPort !== undefined) {
    servePort = explicitPort;
    decision = await decide(servePort);
    if (decision.kind === 'refuse') throw new Error(decision.reason);
  } else {
    const refused: Array<{ servePort: number; decision: ServePortDecision }> =
      [];
    let chosen: { servePort: number; decision: ServePortDecision } | undefined;
    for (const candidate of automaticServePorts(
      serve.stdout,
      origin,
      input.localApiBase,
    )) {
      const candidateDecision = await decide(candidate);
      if (candidateDecision.kind !== 'refuse') {
        chosen = { servePort: candidate, decision: candidateDecision };
        break;
      }
      refused.push({ servePort: candidate, decision: candidateDecision });
    }
    if (!chosen) {
      throw new Error(
        `Every HTTPS Serve port Station tries (${refused.map((entry) => entry.servePort).join(', ')}) already serves something else, and none is this Station. Free one with \`tailscale serve --https=<port> off\`, or pick a free port with --tailscale-serve-port=<port>; inspect with \`tailscale serve status --json\`.`,
      );
    }
    servePort = chosen.servePort;
    decision = chosen.decision;
    if (servePort !== 443) {
      note =
        refused.length === 0
          ? `Tailscale Serve: reusing this Station's HTTPS address on port ${servePort}.`
          : `Tailscale Serve: ${portList(refused.map((entry) => entry.servePort))} already ${refused.length === 1 ? 'serves' : 'serve'} something else, so this offer uses port ${servePort}.`;
    }
  }

  if (decision.kind === 'keep') {
    return {
      endpoint: decision.endpoint,
      configured: false,
      ...(note ? { note } : {}),
    };
  }
  // The choice above rests on a Serve read taken before up to several
  // seconds of probing; another offer may have taken the port since. Read it
  // again and publish only onto the listener exactly as it was judged.
  // (Tailscale has no compare-and-set, so a change between this read and the
  // write below is still possible, but the window is one command long.)
  const recheck = await command(['serve', 'status', '--json']);
  if (recheck.exitCode !== 0) {
    throw tailscaleFailure('read the HTTPS Serve configuration', recheck);
  }
  const judged = httpsServeMapping(serve.stdout, origin, servePort);
  const current = httpsServeMapping(recheck.stdout, origin, servePort);
  if (JSON.stringify(current) !== JSON.stringify(judged)) {
    if (
      current.kind === 'proxy' &&
      isExpectedProxy(current.proxy, input.localApiBase)
    ) {
      // Another offer for this same Station published it meanwhile.
      return {
        endpoint: decision.endpoint,
        configured: false,
        ...(note ? { note } : {}),
      };
    }
    throw new Error(
      `Tailscale HTTPS Serve on ${decision.endpoint} changed while this offer was checking it. Nothing was overwritten; rerun the offer.`,
    );
  }
  const publish = await command([
    'serve',
    '--bg',
    `--https=${servePort}`,
    local.origin,
  ]);
  if (publish.exitCode !== 0) {
    throw tailscaleFailure('configure HTTPS Serve', publish);
  }
  return {
    endpoint: decision.endpoint,
    configured: true,
    ...(note ? { note } : {}),
  };
}
