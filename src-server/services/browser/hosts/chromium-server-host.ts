/**
 * Phase 1 {@link BrowserHost}: a headless Chromium on the Station host,
 * driven over raw CDP on `--remote-debugging-pipe` (#90, D1/D3).
 *
 * One instance owns ONE browser process for ONE profile directory, for that
 * process's whole life. It is single-use: after the process exits (crash,
 * kill, shutdown) every call fails with {@link BrowserHostExitedError} and the
 * owner starts a new host, which is what lets the session registry bump a
 * generation instead of pretending the old targets survived.
 *
 * Enforcement installed before any target exists, and fail-closed — if any
 * mandatory step is refused the launch is torn down:
 *
 * - No Station listener on this host is reachable. Every connection goes
 *   through a Station-owned egress proxy that decides on the RESOLVED
 *   address and port (`browser-egress-proxy.ts`, `station-listeners.ts`);
 *   loopback is proxied too (`<-loopback>`), QUIC is off and WebRTC may not
 *   use unproxied UDP. CDP `Fetch` failing Station-bound HTTP URLs is a
 *   second, URL-level layer.
 * - Document requests to a URL outside the D2 scope are failed at the network
 *   layer (this catches `file:` — CDP Fetch does see file: documents). Schemes
 *   the network layer never sees (`data:`, `chrome:`, `view-source:`) cannot
 *   be reached renderer-initiated (Chromium refuses those itself) and are
 *   refused browser-initiated by the guarded {@link BrowserHost.cdp} channel.
 *   A committed main-frame URL outside scope is navigated away as the last
 *   line.
 * - Downloads are denied (`Browser.setDownloadBehavior`). Headless Chrome's
 *   default otherwise writes into the user's real Downloads folder.
 * - Popups are admitted as exact targets by the session registry; without a
 *   registry listener they fold into their opener, so the pane stays on one
 *   tab and no second target is left open.
 * - Permissions are denied.
 * - Clipboard: measured 2026-09-22 on macOS with Chrome 153 `--headless=new`,
 *   the headless browser does NOT share the host's system clipboard —
 *   `navigator.clipboard.writeText`, `execCommand('copy')` and editor
 *   `commands` all succeeded inside the browser while `pbpaste` was
 *   unchanged. Its own clipboard is shared by the targets of one profile's
 *   process, so `clipboard-read` stays denied, and the guarded channel
 *   refuses `includeCommandLineAPI` and key-event `commands`. Linux and
 *   Windows are unmeasured.
 */
import { mkdirSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { BROWSER_PANE_TAB_LIMIT } from '@kontourai/station-contracts/workspace-browser-pane';
import { errorMessage } from '../../../utils/error-message.js';
import { sleep } from '../../../utils/sleep.js';
import {
  spawnOwnedChild,
  terminateProcessTree,
} from '../../infra/process-utils.js';
import {
  BrowserEgressProxy,
  type EgressDecisionEvent,
  type EgressLookup,
} from '../browser-egress-proxy.js';
import type {
  BrowserHost,
  BrowserHostKind,
  BrowserTarget,
  BrowserViewport,
  CdpTransport,
} from '../browser-host.js';
import {
  type CdpPipeTerminal,
  CdpPipeTransport,
  CdpTransportClosedError,
} from '../cdp-pipe-transport.js';
import type { EgressPolicy } from '../egress-policy.js';
import {
  isStationSelfUrl,
  type StationListeners,
  stationSelfFetchPatterns,
} from '../station-listeners.js';
import { ABOUT_BLANK, isAllowedBrowserUrl } from '../url-policy.js';

const WEBRTC_PREFERENCE_READ = `async function(expectedUrl, preference) {
  try {
    if (document.readyState !== 'complete')
      await new Promise(resolve => addEventListener('load', resolve, {once: true}));
    if (location.href !== expectedUrl) return null;
    const text = document.body.innerText;
    if (preference === 'ip_handling_url' && text.trim() === 'Preference not found: webrtc.ip_handling_url')
      return {urlOverrides: false};
    const value = JSON.parse(text);
    return preference === 'ip_handling_policy'
      ? {policy: value}
      : {urlOverrides: !Array.isArray(value) || value.length !== 0};
  } catch { return null; }
}`;

/** Chromium's own network-error page. It cannot be navigated to directly. */
const CHROME_ERROR_PAGE = 'chrome-error://chromewebdata/';

/**
 * The ONLY methods the public {@link BrowserHost.cdp} channel forwards, and
 * only on a page session this host opened. Everything else —
 * every `Browser.*` and `Target.*` method, `Fetch.*`, storage and download
 * controls, and `DOM.setFileInputFiles` — stays host-owned, because
 * `Target.attachToTarget{flatten:false}` + `Target.sendMessageToTarget` or
 * `Target.attachToBrowserTarget` would tunnel ANY method past a deny-list.
 * Adding an entry requires updating the pinning test.
 */
export const PAGE_SESSION_CDP_ALLOWLIST: readonly string[] = Object.freeze([
  // Navigation. Page.navigate is URL-checked below; navigateToHistoryEntry is
  // checked against the entry's URL. Reload and stop keep the current URL.
  'Page.navigate',
  'Page.reload',
  'Page.stopLoading',
  'Page.getNavigationHistory',
  'Page.navigateToHistoryEntry',
  // Observation: frames the pane streams and the agent inspects.
  'Page.enable',
  'Page.getFrameTree',
  'Page.getLayoutMetrics',
  'Page.captureScreenshot',
  'Page.startScreencast',
  'Page.stopScreencast',
  'Page.screencastFrameAck',
  // Answering a JavaScript dialog. A headless dialog is invisible and holds
  // the input that opened it pending, so the screencast producer must answer
  // every one (live-surface producer contract); it only dismisses or accepts,
  // it cannot open anything.
  'Page.handleJavaScriptDialog',
  // An isolated script world for the agent tools' own reads and locators
  // (#90 #122/#123): the page's JavaScript cannot redefine what Station's
  // code sees there (prototypes, globals). Never with universal access,
  // which would grant the world cross-origin reach (refused below).
  'Page.createIsolatedWorld',
  // Input the human or agent sends into the page (the lease decides who).
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.dispatchTouchEvent',
  'Input.insertText',
  'Input.imeSetComposition',
  // Page-realm script: locators and element handles run here. It has the
  // page's own authority only (same as the page's JS); D4 gates the tool.
  'Runtime.enable',
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'Runtime.getProperties',
  'Runtime.releaseObject',
  'Runtime.releaseObjectGroup',
  'Runtime.awaitPromise',
  // DOM reads (and focus, which a click also does). Never setFileInputFiles:
  // it reads host files into the page.
  'DOM.enable',
  'DOM.getDocument',
  'DOM.querySelector',
  'DOM.querySelectorAll',
  'DOM.describeNode',
  'DOM.resolveNode',
  'DOM.requestNode',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.getOuterHTML',
  'DOM.getAttributes',
  'DOM.getNodeForLocation',
  'DOM.scrollIntoViewIfNeeded',
  'DOM.focus',
  // Accessibility tree reads for snapshots.
  'Accessibility.enable',
  'Accessibility.disable',
  'Accessibility.getFullAXTree',
  'Accessibility.getPartialAXTree',
  'Accessibility.queryAXTree',
  'Accessibility.getRootAXNode',
  'Accessibility.getChildAXNodes',
  // Viewport and media emulation for the pane's size and responsive checks.
  'Emulation.setDeviceMetricsOverride',
  'Emulation.clearDeviceMetricsOverride',
  'Emulation.setEmulatedMedia',
  'Emulation.setTouchEmulationEnabled',
  // Diagnostics event streams (console, network log); no interception.
  'Network.enable',
  'Network.disable',
  'Log.enable',
]);
const PAGE_SESSION_CDP_ALLOWED = new Set(PAGE_SESSION_CDP_ALLOWLIST);

/**
 * Parameters an allowed method may not carry:
 * - `includeCommandLineAPI` exposes DevTools console helpers such as
 *   `copy()`, which writes the clipboard;
 * - `Input.dispatchKeyEvent.commands` runs editor commands (copy, paste,
 *   selectAll) outside the page's own permission checks;
 * - `Page.reload.scriptToEvaluateOnLoad` is script evaluation by another
 *   name; the D4 eval tool will get its own gated path.
 * - `Page.createIsolatedWorld.grantUniveralAccess` would let the world reach
 *   across origins.
 */
function refusedCdpParam(
  method: string,
  params: object | undefined,
): string | undefined {
  const p = (params ?? {}) as Record<string, unknown>;
  if (
    (method === 'Runtime.evaluate' || method === 'Runtime.callFunctionOn') &&
    p.includeCommandLineAPI !== undefined &&
    p.includeCommandLineAPI !== false
  )
    return 'includeCommandLineAPI';
  if (
    method === 'Input.dispatchKeyEvent' &&
    p.commands !== undefined &&
    !(Array.isArray(p.commands) && p.commands.length === 0)
  )
    return 'commands';
  if (method === 'Page.reload' && p.scriptToEvaluateOnLoad !== undefined)
    return 'scriptToEvaluateOnLoad';
  // CDP spells it `grantUniveralAccess`; refuse both spellings.
  if (
    method === 'Page.createIsolatedWorld' &&
    ((p.grantUniveralAccess !== undefined && p.grantUniveralAccess !== false) ||
      (p.grantUniversalAccess !== undefined &&
        p.grantUniversalAccess !== false))
  )
    return 'grantUniveralAccess';
  return undefined;
}

/** Permission names denied at launch. The first five are mandatory. */
export const MANDATORY_DENIED_PERMISSIONS = [
  'geolocation',
  'notifications',
  'camera',
  'microphone',
  'clipboard-read',
] as const;
export const BEST_EFFORT_DENIED_PERMISSIONS = [
  'midi',
  'background-sync',
  'persistent-storage',
  'screen-wake-lock',
  'display-capture',
  'idle-detection',
  'local-fonts',
  'window-management',
  'payment-handler',
  'nfc',
  'storage-access',
] as const;

const POPUP_URL_GRACE_MS = 3_000;

/**
 * How long a popup may take to be adopted (attached, admitted, set up)
 * before it is closed and its tab slot released.
 */
const POPUP_ADOPTION_TIMEOUT_MS = 15_000;

/** One popup adoption: how it reports admission, and how it is abandoned. */
interface PopupAttempt {
  /** Settles the popup's held document request: continue or fail. */
  admit(accepted: boolean): void;
  /** Set once the adoption timed out: it must not admit after that. */
  abandoned: boolean;
  /** Releases its in-flight tab slot (`creating`); idempotent. */
  release(): void;
}

/** A launch failure recognised from the browser's own stderr. */
export type ChromiumLaunchFailure =
  | 'sandbox-unavailable'
  | 'mac-sandbox-blocked';

/**
 * Pure: the known fatal cause in a Chromium stderr excerpt, if any.
 *
 * `sandbox-unavailable` is Chromium's Linux zygote refusing to start without a
 * sandbox (`zygote_host_impl_linux.cc`): unprivileged user namespaces are
 * refused (Ubuntu 23.10+ AppArmor `apparmor_restrict_unprivileged_userns`, or
 * a distro sysctl) and no setuid sandbox is installed.
 */
function classifyChromiumStderr(
  stderr: string,
): ChromiumLaunchFailure | undefined {
  if (/FATAL:[^\]\n]*\] No usable sandbox!/.test(stderr))
    return 'sandbox-unavailable';
  // The Mac helper reports this before the GPU process dies. SIGTRAP and
  // the GPU failure alone have other causes.
  if (/^aperitif: Failed to initialize sandbox\r?$/m.test(stderr))
    return 'mac-sandbox-blocked';
  return undefined;
}

export class BrowserHostExitedError extends Error {
  constructor(
    /** Server-side detail (may quote browser stderr); never sent to clients. */
    readonly reason: string,
    readonly failure?: ChromiumLaunchFailure,
  ) {
    super(`The browser host is no longer running (${reason}).`);
    this.name = 'BrowserHostExitedError';
  }
}

export class BrowserHostPolicyError extends Error {
  constructor(
    readonly method: string,
    readonly code:
      | 'host-owned-method'
      | 'url-not-allowed'
      | 'profile-mismatch'
      | 'foreign-session'
      | 'param-not-allowed'
      | 'webrtc-policy-unverified',
  ) {
    super(
      code === 'webrtc-policy-unverified'
        ? 'HTML preview could not verify a restrictive effective WebRTC policy; the browser is unsupported or enterprise policy overrides its profile.'
        : code === 'url-not-allowed'
          ? `${method} was refused: the URL is outside the Browser pane's scope.`
          : code === 'profile-mismatch'
            ? 'This browser host already runs a different profile directory.'
            : code === 'foreign-session'
              ? `${method} was refused: only page sessions this host opened are reachable.`
              : code === 'param-not-allowed'
                ? `${method} was refused: a parameter it carries is reserved to the browser host.`
                : `${method} is reserved to the browser host.`,
    );
    this.name = 'BrowserHostPolicyError';
  }
}

export interface ChromiumLaunch {
  readonly transport: CdpTransport;
  readonly pid: number | undefined;
  /** Resolves with a human-readable reason once the process has exited. */
  readonly exited: Promise<string>;
  /** The classified cause from the browser's stderr, once one is seen. */
  readonly failure?: () => ChromiumLaunchFailure | undefined;
  /** Kill the process tree and forget its orphan-registry record. */
  terminate(): Promise<void>;
}

export type ChromiumLauncher = (request: {
  executablePath: string;
  args: readonly string[];
  onDiagnostic?: (event: PreviewDiagnostic) => void;
}) => ChromiumLaunch;

type CloseOrigin =
  | 'policy-cleanup'
  | 'startup-scan'
  | 'untracked-grace'
  | 'owned-close'
  | 'open-failure'
  | 'popup-fold'
  | 'unknown';
type DiagnosticStep = 'browserClose' | 'terminate' | 'proxyClose';
type DiagnosticState = 'STARTED' | 'RESOLVED' | 'REJECTED';
type StderrCounts = Record<
  | 'sandbox'
  | 'assertion'
  | 'fatal'
  | 'abort'
  | 'signal'
  | 'oom'
  | 'stack'
  | 'other',
  number
>;
const DIAGNOSTIC_SIGNALS = [
  'SIGABRT',
  'SIGKILL',
  'SIGTERM',
  'SIGINT',
  'SIGSEGV',
  'SIGILL',
  'SIGBUS',
  'SIGFPE',
  'SIGTRAP',
  'SIGQUIT',
  'SIGHUP',
] as const;
export type PreviewDiagnostic =
  | {
      type: 'child-exit';
      code: number | null;
      signal: (typeof DIAGNOSTIC_SIGNALS)[number] | 'none' | 'other';
    }
  | { type: 'spawn-error'; category: 'ENOENT' | 'EACCES' | 'EPERM' | 'other' }
  | ({ type: 'pipe' } & CdpPipeTerminal)
  | {
      type: 'step';
      step: Exclude<DiagnosticStep, 'proxyClose'>;
      state: DiagnosticState;
    }
  | {
      type: 'step';
      step: 'proxyClose';
      origin: 'exit' | 'shutdown' | 'launch-failure';
      state: DiagnosticState;
    }
  | {
      type: 'close';
      origin: CloseOrigin;
      state: 'sent' | 'answered' | 'rejected' | 'destroyed';
      target: string | null;
      session: string | null;
      exhausted: boolean;
    }
  | {
      type: 'stderr';
      state: 'end' | 'close' | 'error' | 'drained' | 'expired';
      counts: StderrCounts;
      scanned: number;
      observed: number;
      scanExhausted: boolean;
      overlongLine: boolean;
      saturated: boolean;
    };

export interface ChromiumServerHostOptions {
  /** Trusted disposable renderers only; bounds V8 heap, not total process RSS. */
  jsHeapLimitMb?: 128;
  /** Disposable previews: refuse browser-side DNS resolution, including ICE. */
  denyHostResolution?: boolean;
  /** Refuse startup unless Chromium reports the restrictive effective policy. */
  requireRestrictedWebRtc?: boolean;
  executablePath: string;
  faviconEnabled?: () => boolean;
  /**
   * The profile's egress policy (Station listeners plus the actor's reach,
   * D7), re-read for every connection. Required so no caller can forget it.
   */
  egressPolicy: EgressPolicy;
  /** Egress-proxy seam (tests): hostname resolution. */
  egress?: { lookup?: EgressLookup };
  launcher?: ChromiumLauncher;
  launchTimeoutMs?: number;
  /** Test seam: how long a popup adoption may take. */
  popupAdoptionTimeoutMs?: number;
  /** Test seam: how long a page nobody holds stays awake. */
  awakeLingerMs?: number;
  /** Diagnostics sink for non-fatal enforcement events. */
  onEvent?: (event: ChromiumHostEvent) => void;
}

export type ChromiumHostEvent =
  | { kind: 'preview-diagnostic'; diagnostic: PreviewDiagnostic }
  | { kind: 'request-blocked'; reason: PausedRequestBlock; url: string }
  | { kind: 'popup-folded'; openerTargetId: string; url: string | undefined }
  | {
      kind: 'committed-url-refused';
      targetId: string;
      url: string;
      frame: 'main' | 'subframe';
      /**
       * The document DID commit (and may have run briefly) before it was
       * replaced with about:blank: this is post-commit replacement, not a
       * pre-load block.
       */
      outcome: 'replaced-after-commit';
    }
  | { kind: 'untracked-target-closed'; targetId: string; url: string }
  | { kind: 'permission-deny-skipped'; permission: string; error: string }
  | {
      kind: 'launch-failed';
      /** Includes a browser stderr excerpt: log it, never send it to a client. */
      reason: string;
      failure?: ChromiumLaunchFailure;
    }
  | ({ kind: 'egress-refused' } & EgressDecisionEvent);

export type PausedRequestBlock = 'station-self' | 'disallowed-url' | 'popup';

export type PausedRequestDecision =
  | { action: 'continue' }
  | { action: 'fail'; reason: PausedRequestBlock };

/** Pure: what to do with one request CDP Fetch paused. */
export function decidePausedRequest(
  request: { url: string; resourceType: string; frameId?: string },
  context: {
    stationListeners: StationListeners;
    interfaceAddresses?: readonly string[];
    popupFrameIds: ReadonlySet<string>;
  },
): PausedRequestDecision {
  if (
    isStationSelfUrl(
      request.url,
      context.stationListeners,
      context.interfaceAddresses,
    )
  )
    return { action: 'fail', reason: 'station-self' };
  if (request.resourceType !== 'Document') return { action: 'continue' };
  if (
    request.frameId !== undefined &&
    context.popupFrameIds.has(request.frameId)
  )
    return { action: 'fail', reason: 'popup' };
  if (!isAllowedBrowserUrl(request.url))
    return { action: 'fail', reason: 'disallowed-url' };
  return { action: 'continue' };
}

/** A main-frame URL that may stay committed. */
function isAllowedCommittedUrl(url: string): boolean {
  return url === CHROME_ERROR_PAGE || isAllowedBrowserUrl(url);
}

/**
 * A subframe URL that may stay committed: the main-frame scope
 * plus `about:srcdoc` (an inline iframe). A subframe on `data:`, `blob:`,
 * `filesystem:` or any other scheme is replaced with about:blank AFTER it
 * commits — it is not blocked before load, so its document can run briefly.
 * Those schemes never reach the network, so no earlier layer can see them.
 */
function isAllowedSubframeUrl(url: string): boolean {
  return url === 'about:srcdoc' || isAllowedCommittedUrl(url);
}

/** Pure launch argument list. */
export function buildChromiumArgs(input: {
  profileDir: string;
  /** The egress proxy (`http://127.0.0.1:<port>`); required. */
  proxyServer: string;
}): string[] {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(input.proxyServer)) {
    throw new Error(
      'Refusing to launch Chromium without its loopback egress proxy.',
    );
  }
  return [
    '--headless=new',
    '--remote-debugging-pipe',
    `--user-data-dir=${input.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--disable-sync',
    '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--mute-audio',
    // Never touch the user's real keychain / keyring from a headless profile.
    '--password-store=basic',
    '--use-mock-keychain',
    // Every connection, loopback included, goes through the egress proxy.
    `--proxy-server=${input.proxyServer}`,
    '--proxy-bypass-list=<-loopback>',
    // QUIC and non-proxied WebRTC UDP would sidestep an HTTP proxy.
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    // No launch tab: every page target is one this host created.
    '--no-startup-window',
  ];
}

const CHROMIUM_ENV_ALLOWLIST =
  /^(HOME|USER|LOGNAME|PATH|TMPDIR|TEMP|TMP|LANG|LANGUAGE|TZ|LC_[A-Z]+|DISPLAY|WAYLAND_DISPLAY|XDG_[A-Z_]+|DBUS_SESSION_BUS_ADDRESS|FONTCONFIG_[A-Z_]+|SystemRoot|SYSTEMROOT|windir|WINDIR|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|PROGRAMDATA|ProgramFiles|PROGRAMFILES|ProgramFiles\(x86\)|PROGRAMFILES\(X86\)|CommonProgramFiles|COMSPEC|ComSpec|PATHEXT|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/;

/**
 * The browser gets a minimal environment: it renders untrusted pages and has
 * no business holding Station's provider keys or tokens.
 */
export function chromiumEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && CHROMIUM_ENV_ALLOWLIST.test(key))
      out[key] = value;
  }
  return out;
}

const STDERR_TAIL_BYTES = 4096;
/** How long an exit waits for the rest of stderr (helpers can hold it open). */
const STDERR_DRAIN_MS = 500;

function stderrDiagnostics(report: (event: PreviewDiagnostic) => void) {
  const counts: StderrCounts = {
    sandbox: 0,
    assertion: 0,
    fatal: 0,
    abort: 0,
    signal: 0,
    oom: 0,
    stack: 0,
    other: 0,
  };
  const markers: [keyof StderrCounts, readonly string[]][] = [
    ['sandbox', ['No usable sandbox!']],
    ['assertion', ['CHECK', 'Check failed', 'DCHECK']],
    ['fatal', ['FATAL']],
    ['abort', ['SIGABRT', 'Received signal 6']],
    ['signal', ['SIGSEGV', 'SIGILL', 'SIGBUS', 'SIGFPE']],
    ['oom', ['Out of memory', 'Allocation failed']],
    ['stack', ['Stack trace:', '#0 ']],
  ];
  const seen = new Set<keyof StderrCounts>();
  const emitted = new Set<string>();
  let carry = '';
  let prefix = 0;
  let scanned = 0;
  let observed = 0;
  let scanExhausted = false;
  let overlongLine = false;
  let saturated = false;
  let finished = false;
  const bump = (key: keyof StderrCounts) => {
    if (counts[key] === 65535) saturated = true;
    else counts[key]++;
  };
  const endLine = () => {
    if (prefix && seen.size === 0) bump('other');
    prefix = 0;
    carry = '';
    seen.clear();
  };
  return {
    consume(chunk: Buffer) {
      if (observed + chunk.length > 65535) saturated = true;
      observed = Math.min(65535, observed + chunk.length);
      if (finished) return;
      const limit = Math.min(chunk.length, 32768 - scanned);
      scanExhausted ||= limit < chunk.length;
      scanned += limit;
      for (let offset = 0; offset < limit; offset += 64) {
        const slice = chunk.subarray(offset, Math.min(offset + 64, limit));
        let start = 0;
        while (start < slice.length) {
          const newline = slice.indexOf(10, start);
          const end = newline < 0 ? slice.length : newline;
          const take = Math.min(end - start, Math.max(0, 256 - prefix));
          if (take) {
            const text =
              carry + slice.subarray(start, start + take).toString('latin1');
            for (const [key, literals] of markers) {
              if (
                !seen.has(key) &&
                literals.some((literal) => text.includes(literal))
              ) {
                seen.add(key);
                bump(key);
              }
            }
            carry = text.slice(-63);
          }
          prefix = Math.min(257, prefix + end - start);
          overlongLine ||= prefix > 256;
          if (newline < 0) break;
          endLine();
          start = end + 1;
        }
      }
    },
    finish(state: Extract<PreviewDiagnostic, { type: 'stderr' }>['state']) {
      if (emitted.has(state)) return;
      emitted.add(state);
      if (!finished) endLine();
      finished = true;
      report({
        type: 'stderr',
        state,
        counts: { ...counts },
        scanned,
        observed,
        scanExhausted,
        overlongLine,
        saturated,
      });
    },
  };
}

/** Production launcher: an owned, orphan-registered child with a CDP pipe. */
export const launchChromiumProcess: ChromiumLauncher = ({
  executablePath,
  args,
  onDiagnostic,
}) => {
  const report = (event: PreviewDiagnostic) => {
    try {
      onDiagnostic?.(event);
    } catch {
      /* Observers do not own launch outcomes. */
    }
  };
  const diagnostic = onDiagnostic ? stderrDiagnostics(report) : undefined;
  const { proc, release } = spawnOwnedChild(executablePath, [...args], {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    env: chromiumEnvironment(process.env),
  });
  let stderrTail = '';
  let failure: ChromiumLaunchFailure | undefined;
  // Classified as it arrives, and before the tail is trimmed: one write can
  // carry the FATAL line and kilobytes of stack after it. The unfinished
  // last line of earlier output is kept with the chunk, so a line split
  // across writes still classifies.
  let lineCarry = '';
  proc.stderr?.on('data', (chunk: Buffer) => {
    diagnostic?.consume(chunk);
    const text = chunk.toString('utf8');
    const scanned = lineCarry + text;
    failure ??= classifyChromiumStderr(scanned);
    const lastNewline = scanned.lastIndexOf('\n');
    lineCarry = scanned.slice(lastNewline + 1).slice(-STDERR_TAIL_BYTES);
    stderrTail = (stderrTail + text).slice(-STDERR_TAIL_BYTES);
  });
  proc.stderr?.on('error', () => diagnostic?.finish('error'));
  let stderrDone = !proc.stderr;
  const stderrEnded = new Promise<void>((resolve) => {
    if (!proc.stderr) return resolve();
    proc.stderr.once('end', () => {
      stderrDone = true;
      diagnostic?.finish('end');
      resolve();
    });
    proc.stderr.once('close', () => {
      stderrDone = true;
      diagnostic?.finish('close');
      resolve();
    });
  });
  const transport = new CdpPipeTransport(
    proc.stdio[3] as Writable,
    proc.stdio[4] as Readable,
    { onTerminal: (event) => report({ type: 'pipe', ...event }) },
  );
  const exited = new Promise<string>((resolve) => {
    proc.once('exit', async (code, signal) => {
      report({
        type: 'child-exit',
        code,
        signal:
          signal === null
            ? 'none'
            : (DIAGNOSTIC_SIGNALS.find((candidate) => candidate === signal) ??
              'other'),
      });
      // 'exit' can precede the last stderr chunk; the cause is often in it.
      await Promise.race([stderrEnded, sleep(STDERR_DRAIN_MS)]);
      diagnostic?.finish(stderrDone ? 'drained' : 'expired');
      const tail = stderrTail.trim().split('\n').slice(-3).join(' | ');
      resolve(
        `browser process exited (code ${code ?? 'none'}, signal ${signal ?? 'none'})${tail ? `: ${tail}` : ''}`,
      );
    });
    proc.once('error', (error: NodeJS.ErrnoException) => {
      report({
        type: 'spawn-error',
        category:
          error.code === 'ENOENT' ||
          error.code === 'EACCES' ||
          error.code === 'EPERM'
            ? error.code
            : 'other',
      });
      resolve(`browser process failed to start: ${error.message}`);
    });
  });
  void exited.then(() => {
    // The browser process died (crash, kill) but its helpers — renderers,
    // GPU, network service — share its process group and can outlive it
    // (observed on macOS after a SIGKILL of the browser). Reap the group.
    if (process.platform !== 'win32' && typeof proc.pid === 'number') {
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch {
        // The group is already empty.
      }
    }
    release();
    void transport.close();
  });
  return {
    transport,
    pid: proc.pid,
    exited,
    failure: () => failure,
    async terminate() {
      try {
        await terminateProcessTree(proc, { processGroup: true });
      } finally {
        release();
      }
    },
  };
};

interface TargetState {
  sessionId: string;
  viewport: BrowserViewport;
  unsubscribe: () => void;
  /** Set while the page is kept awake (see {@link BrowserHost.keepAwake}). */
  awake?: {
    holds: number;
    started: Promise<unknown>;
    timer?: NodeJS.Timeout;
  };
}

interface Running {
  profileDir: string;
  launch: ChromiumLaunch;
  proxy: BrowserEgressProxy;
  targets: Map<string, TargetState>;
  popups: Map<
    string,
    { openerTargetId: string; folded: boolean; timer?: NodeJS.Timeout }
  >;
  popupAdoptions: Map<string, Promise<boolean>>;
  unsubscribe: Array<() => void>;
  /** Target.createTarget calls in flight (their targets are not yet known). */
  creating: number;
  /** Every target id this host created, from the moment createTarget answers. */
  created: Set<string>;
  /** Page targets awaiting the untracked-target check. */
  pendingUntracked: Map<string, NodeJS.Timeout>;
  /**
   * Targets this host closed, until the browser reports them destroyed:
   * their late events are neither a new popup nor an untracked page.
   */
  closing: Set<string>;
  /** Each target's current main-frame page-world script context. */
  mainWorlds: Map<
    string,
    { id: number; uniqueId: string; origin: string | undefined }
  >;
  /** One-shot documents this host serves to its own targets' main frames. */
  served: Map<string, string>;
  /** Recently destroyed targets: a late info event must not re-close them. */
  destroyed: Set<string>;
}

/**
 * Where {@link ChromiumServerHost.openTarget} serves a caller's document. The
 * `.invalid` name never resolves and the request never leaves the browser:
 * CDP Fetch answers it for that one target's main frame, once. A page with a
 * real site matters: Chrome 158 aborts the whole browser (CHECK `has_site_`
 * in site_instance_impl.cc) when an about:blank page adds a sandboxed srcdoc
 * frame while sandboxed frames get their own process (#4917).
 */
export const SERVED_DOCUMENT_URL = 'http://station-document.invalid/';

/** Destroyed target ids remembered against late `targetInfoChanged` events. */
const DESTROYED_TARGET_MEMORY = 256;

/**
 * Closed-but-not-yet-destroyed ids are bounded the same way, oldest dropped.
 * An id evicted from `closing` is still ignored while `destroyed` holds it.
 * One evicted from both (256 other closes with no destroyed report for it
 * since, which a live browser does not do) would, on a late info event, be
 * treated as an unknown page again: the popup or untracked-page policy then
 * decides and closes it, the same as for any page this host never saw.
 */
const CLOSING_TARGET_MEMORY = 256;

/** Remember a closed target id, dropping the oldest past the bound. */
function rememberClosing(closing: Set<string>, targetId: string): void {
  closing.add(targetId);
  if (closing.size > CLOSING_TARGET_MEMORY)
    closing.delete(closing.values().next().value!);
}

/** Grace before an unknown page target (not ours, not a popup) is closed. */
const UNTRACKED_TARGET_GRACE_MS = 1_000;
/**
 * How long a page nobody holds stays awake: it bridges the pause between two
 * calls of an agent, and a viewer that reconnects.
 */
const PAGE_AWAKE_LINGER_MS = 60_000;
/**
 * How long waking a page is waited for. A page behind a JavaScript dialog or
 * in an endless loop does not answer until it is free again; it wakes then,
 * and nobody may wait for that: an agent's call has its own bounds, and a
 * viewer must be able to leave.
 */
const PAGE_AWAKE_WAIT_MS = 1_000;

/** How long a launch whose pipe closed waits for the process exit. */
const LAUNCH_EXIT_GRACE_MS = 2_000;

/** The promise's value, or undefined if it has not settled within `ms`. */
function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// The pipe can close before stderr drains, even after the version check
// succeeds if the first renderer dies while attaching.
async function browserExitAfterPipeClose(
  launch: ChromiumLaunch,
  error: CdpTransportClosedError,
) {
  const reason = await settleWithin(launch.exited, LAUNCH_EXIT_GRACE_MS);
  return new BrowserHostExitedError(
    reason ?? error.message,
    launch.failure?.(),
  );
}

/** A bounded host step that did not finish in time. */
class HostStepTimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`${what} timed out after ${ms}ms`);
    this.name = 'HostStepTimeoutError';
  }
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  what: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new HostStepTimeoutError(what, ms)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export class ChromiumServerHost implements BrowserHost {
  private popupListener:
    | ((openerTargetId: string, target: BrowserTarget, url: string) => boolean)
    | undefined;
  private readonly titleListeners = new Set<
    (targetId: string, title: string) => void
  >();
  private readonly faviconListeners = new Set<
    (targetId: string, favicon: string | undefined) => void
  >();
  onFaviconChanged(
    fn: (targetId: string, favicon: string | undefined) => void,
  ): () => void {
    this.faviconListeners.add(fn);
    return () => this.faviconListeners.delete(fn);
  }
  private readonly targetClosedListeners = new Set<
    (targetId: string) => void
  >();

  onPopup(
    fn: (openerTargetId: string, target: BrowserTarget, url: string) => boolean,
  ): () => void {
    this.popupListener = fn;
    return () => {
      if (this.popupListener === fn) this.popupListener = undefined;
    };
  }

  onTitleChanged(fn: (targetId: string, title: string) => void): () => void {
    this.titleListeners.add(fn);
    return () => this.titleListeners.delete(fn);
  }

  onTargetClosed(fn: (targetId: string) => void): () => void {
    this.targetClosedListeners.add(fn);
    return () => this.targetClosedListeners.delete(fn);
  }

  readonly kind: BrowserHostKind = 'server-chromium';
  private running: Running | undefined;
  private starting: Promise<Running> | undefined;
  private exitReason: string | undefined;
  private exitFailure: ChromiumLaunchFailure | undefined;
  private shuttingDown = false;
  private readonly exitListeners = new Set<(reason: string) => void>();
  private readonly launcher: ChromiumLauncher;
  private readonly guarded: CdpTransport;
  private readonly diagnosticIdentities = new Map<
    string,
    { alias: string; session: string | null; origin: CloseOrigin }
  >();
  private identitiesExhausted = false;

  private reportDiagnostic(diagnostic: PreviewDiagnostic): void {
    if (!this.options.requireRestrictedWebRtc) return;
    try {
      this.options.onEvent?.({ kind: 'preview-diagnostic', diagnostic });
    } catch {
      /* Observation must not replace the host outcome. */
    }
  }

  private diagnosticIdentity(
    kind: 'target' | 'session',
    value: unknown,
  ): string | null {
    if (!this.options.requireRestrictedWebRtc || !this.options.onEvent)
      return null;
    if (typeof value !== 'string' || value.length > 128) {
      this.identitiesExhausted = true;
      return null;
    }
    const key = `${kind}:${value}`;
    const existing = this.diagnosticIdentities.get(key);
    if (existing) return existing.alias;
    if (this.diagnosticIdentities.size >= 96) {
      this.identitiesExhausted = true;
      return null;
    }
    const alias = `${kind === 'target' ? 't' : 's'}${this.diagnosticIdentities.size + 1}`;
    this.diagnosticIdentities.set(key, {
      alias,
      session: null,
      origin: 'unknown',
    });
    return alias;
  }

  private linkDiagnosticTarget(targetId: string, sessionId: string): void {
    const target = this.diagnosticIdentity('target', targetId);
    const session = this.diagnosticIdentity('session', sessionId);
    const entry =
      target === null
        ? undefined
        : this.diagnosticIdentities.get(`target:${targetId}`);
    if (entry) entry.session = session;
  }

  private closeDiagnostic(
    targetId: string,
    origin: CloseOrigin,
    state: 'sent' | 'answered' | 'rejected' | 'destroyed',
  ): void {
    const target = this.diagnosticIdentity('target', targetId);
    const entry =
      target === null
        ? undefined
        : this.diagnosticIdentities.get(`target:${targetId}`);
    if (entry && state === 'sent') entry.origin = origin;
    this.reportDiagnostic({
      type: 'close',
      origin: state === 'destroyed' ? (entry?.origin ?? 'unknown') : origin,
      state,
      target,
      session: entry?.session ?? null,
      exhausted: this.identitiesExhausted,
    });
  }

  constructor(private readonly options: ChromiumServerHostOptions) {
    this.launcher = options.launcher ?? launchChromiumProcess;
    this.guarded = this.createGuardedTransport();
  }

  /** The browser process id while running (diagnostics and tests). */
  get pid(): number | undefined {
    return this.running?.launch.pid;
  }

  get exited(): string | undefined {
    return this.exitReason;
  }

  async openTarget(p: {
    profileDir: string;
    viewport: BrowserViewport;
    /** Load this HTML as the main document (see {@link SERVED_DOCUMENT_URL}). */
    document?: string;
  }): Promise<BrowserTarget> {
    const running = await this.ensureRunning(p.profileDir);
    const transport = running.launch.transport;
    running.creating += 1;
    let targetId: string | undefined;
    try {
      ({ targetId } = await transport.send<{ targetId: string }>(
        'Target.createTarget',
        { url: ABOUT_BLANK },
      ));
      // Known as ours before the (possibly slow) attach completes.
      running.created.add(targetId);
      const { sessionId } = await transport.send<{ sessionId: string }>(
        'Target.attachToTarget',
        { targetId, flatten: true },
      );
      this.linkDiagnosticTarget(targetId, sessionId);
      const unsubscribe = this.watchTarget(running, targetId, sessionId);
      running.targets.set(targetId, {
        sessionId,
        unsubscribe,
        viewport: { ...p.viewport },
      });
      const pending = running.pendingUntracked.get(targetId);
      if (pending) clearTimeout(pending);
      running.pendingUntracked.delete(targetId);
      await transport.send('Page.enable', {}, sessionId);
      if (this.options.faviconEnabled?.() === true)
        await transport.send(
          'Network.enable',
          { maxTotalBufferSize: 262144, maxResourceBufferSize: 32768 },
          sessionId,
        );
      await transport.send(
        'Emulation.setDeviceMetricsOverride',
        {
          width: p.viewport.width,
          height: p.viewport.height,
          deviceScaleFactor: p.viewport.deviceScaleFactor,
          mobile: p.viewport.mobile === true,
        },
        sessionId,
      );
      // A mobile viewport takes touch input, exactly as the session
      // registry's viewport change applies it.
      if (p.viewport.mobile === true)
        await transport.send(
          'Emulation.setTouchEmulationEnabled',
          { enabled: true },
          sessionId,
        );
      if (p.document !== undefined)
        await this.loadServedDocument(running, targetId, sessionId, p.document);
      return { targetId, cdpSessionId: sessionId };
    } catch (error) {
      if (targetId)
        await this.closeTarget(targetId, 'open-failure').catch(() => {});
      if (error instanceof CdpTransportClosedError)
        throw await browserExitAfterPipeClose(running.launch, error);
      throw error;
    } finally {
      running.creating -= 1;
    }
  }

  cdp(): CdpTransport {
    return this.guarded;
  }

  /**
   * Chromium shows one tab per window. Every other one is hidden to it: it
   * draws no frames and does not answer a mouse move, although a person may
   * be watching each of them in a pane of their own. Focus emulation makes
   * Chromium treat a page as the one in front.
   */
  async keepAwake(targetId: string): Promise<() => void> {
    const running = this.running;
    const target = running?.targets.get(targetId);
    if (!running || !target) return () => {};
    const emulate = (enabled: boolean) =>
      running.launch.transport
        .send(
          'Emulation.setFocusEmulationEnabled',
          { enabled },
          target.sessionId,
        )
        .catch(() => {});
    target.awake ??= {
      holds: 0,
      started: withTimeout(
        emulate(true),
        PAGE_AWAKE_WAIT_MS,
        'waking the page',
      ).catch(() => {}),
    };
    const awake = target.awake;
    clearTimeout(awake.timer);
    awake.holds += 1;
    await awake.started;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      awake.holds -= 1;
      if (awake.holds > 0) return;
      awake.timer = setTimeout(() => {
        target.awake = undefined;
        if (running.targets.get(targetId) === target) void emulate(false);
      }, this.options.awakeLingerMs ?? PAGE_AWAKE_LINGER_MS);
      awake.timer.unref?.();
    };
  }

  mainWorld(targetId: string): string | undefined {
    return this.running?.mainWorlds.get(targetId)?.uniqueId;
  }

  mainWorldOrigin(targetId: string, uniqueId: string): string | undefined {
    const world = this.running?.mainWorlds.get(targetId);
    return world?.uniqueId === uniqueId ? world.origin : undefined;
  }

  async closeTarget(
    targetId: string,
    origin: CloseOrigin = 'owned-close',
  ): Promise<void> {
    const running = this.requireRunning();
    const target = running.targets.get(targetId);
    target?.unsubscribe();
    running.targets.delete(targetId);
    running.created.delete(targetId);
    rememberClosing(running.closing, targetId);
    this.closeDiagnostic(targetId, origin, 'sent');
    try {
      await running.launch.transport.send('Target.closeTarget', { targetId });
      this.closeDiagnostic(targetId, origin, 'answered');
    } catch (error) {
      this.closeDiagnostic(targetId, origin, 'rejected');
      throw error;
    }
  }

  onExit(fn: (reason: string) => void): () => void {
    if (this.exitReason !== undefined) {
      const reason = this.exitReason;
      queueMicrotask(() => fn(reason));
      return () => {};
    }
    this.exitListeners.add(fn);
    return () => {
      this.exitListeners.delete(fn);
    };
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const starting = this.starting;
    if (starting) await starting.catch(() => {});
    const running = this.running;
    if (!running) {
      this.markExited('shutdown');
      return;
    }
    this.reportDiagnostic({
      type: 'step',
      step: 'browserClose',
      state: 'STARTED',
    });
    let closeFailed = false;
    await withTimeout(
      running.launch.transport.send('Browser.close'),
      2_000,
      'Browser.close',
    ).catch(() => {
      closeFailed = true;
      this.reportDiagnostic({
        type: 'step',
        step: 'browserClose',
        state: 'REJECTED',
      });
    });
    if (!closeFailed)
      this.reportDiagnostic({
        type: 'step',
        step: 'browserClose',
        state: 'RESOLVED',
      });
    this.reportDiagnostic({
      type: 'step',
      step: 'terminate',
      state: 'STARTED',
    });
    try {
      await running.launch.terminate();
      this.reportDiagnostic({
        type: 'step',
        step: 'terminate',
        state: 'RESOLVED',
      });
    } catch (error) {
      this.reportDiagnostic({
        type: 'step',
        step: 'terminate',
        state: 'REJECTED',
      });
      throw error;
    }
    this.reportDiagnostic({
      type: 'step',
      step: 'proxyClose',
      origin: 'shutdown',
      state: 'STARTED',
    });
    try {
      await running.proxy.close();
      this.reportDiagnostic({
        type: 'step',
        step: 'proxyClose',
        origin: 'shutdown',
        state: 'RESOLVED',
      });
    } catch (error) {
      this.reportDiagnostic({
        type: 'step',
        step: 'proxyClose',
        origin: 'shutdown',
        state: 'REJECTED',
      });
      throw error;
    }
    this.markExited('shutdown');
  }

  private requireRunning(): Running {
    if (this.exitReason !== undefined)
      throw new BrowserHostExitedError(this.exitReason, this.exitFailure);
    if (!this.running) throw new BrowserHostExitedError('not started');
    return this.running;
  }

  private async ensureRunning(profileDir: string): Promise<Running> {
    if (this.exitReason !== undefined)
      throw new BrowserHostExitedError(this.exitReason, this.exitFailure);
    const current = this.running ?? (await this.starting);
    if (current) {
      if (current.profileDir !== profileDir)
        throw new BrowserHostPolicyError('openTarget', 'profile-mismatch');
      return current;
    }
    // A shutdown that ran during the wait above found nothing to stop.
    if (this.exitReason !== undefined)
      throw new BrowserHostExitedError(this.exitReason, this.exitFailure);
    this.starting = this.start(profileDir);
    try {
      this.running = await this.starting;
      return this.running;
    } finally {
      this.starting = undefined;
    }
  }

  private async start(profileDir: string): Promise<Running> {
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    const proxy = new BrowserEgressProxy({
      policy: this.options.egressPolicy,
      lookup: this.options.egress?.lookup,
      onRefused: (event) =>
        this.options.onEvent?.({ kind: 'egress-refused', ...event }),
    });
    await proxy.start();
    let launch: ChromiumLaunch;
    try {
      launch = this.launcher({
        executablePath: this.options.executablePath,
        onDiagnostic: this.options.requireRestrictedWebRtc
          ? (event) => this.reportDiagnostic(event)
          : undefined,
        args: [
          ...buildChromiumArgs({
            profileDir,
            proxyServer: proxy.proxyServerArg,
          }),
          ...(this.options.denyHostResolution
            ? ['--host-resolver-rules=MAP * ~NOTFOUND']
            : []),
          ...(this.options.jsHeapLimitMb
            ? ['--js-flags=--max-old-space-size=128']
            : []),
        ],
      });
    } catch (error) {
      this.reportDiagnostic({
        type: 'step',
        step: 'proxyClose',
        origin: 'launch-failure',
        state: 'STARTED',
      });
      try {
        await proxy.close();
        this.reportDiagnostic({
          type: 'step',
          step: 'proxyClose',
          origin: 'launch-failure',
          state: 'RESOLVED',
        });
      } catch (closeError) {
        this.reportDiagnostic({
          type: 'step',
          step: 'proxyClose',
          origin: 'launch-failure',
          state: 'REJECTED',
        });
        throw closeError;
      }
      throw error;
    }
    const running: Running = {
      profileDir,
      launch,
      proxy,
      targets: new Map(),
      popups: new Map(),
      popupAdoptions: new Map(),
      unsubscribe: [],
      creating: 0,
      created: new Set(),
      pendingUntracked: new Map(),
      closing: new Set(),
      mainWorlds: new Map(),
      served: new Map(),
      destroyed: new Set(),
    };
    void launch.exited.then((reason) => {
      this.reportDiagnostic({
        type: 'step',
        step: 'proxyClose',
        origin: 'exit',
        state: 'STARTED',
      });
      void proxy.close().then(
        () =>
          this.reportDiagnostic({
            type: 'step',
            step: 'proxyClose',
            origin: 'exit',
            state: 'RESOLVED',
          }),
        (error) => {
          this.reportDiagnostic({
            type: 'step',
            step: 'proxyClose',
            origin: 'exit',
            state: 'REJECTED',
          });
          throw error;
        },
      );
      this.exitFailure = launch.failure?.();
      this.markExited(reason);
    });
    try {
      await withTimeout(
        Promise.race([
          launch.transport.send('Browser.getVersion'),
          launch.exited.then((reason) => {
            throw new BrowserHostExitedError(reason);
          }),
        ]),
        this.options.launchTimeoutMs ?? 30_000,
        'Chromium launch',
      );
      await this.installBrowserEnforcement(running);
      if (this.options.requireRestrictedWebRtc)
        await this.verifyWebRtcPolicy(running);
      return running;
    } catch (error) {
      const failure =
        error instanceof CdpTransportClosedError
          ? await browserExitAfterPipeClose(launch, error)
          : error instanceof BrowserHostExitedError
            ? new BrowserHostExitedError(error.reason, launch.failure?.())
            : // A browser that hangs instead of exiting could not start
              // either: the same typed failure, not an untyped 500.
              error instanceof HostStepTimeoutError
              ? new BrowserHostExitedError(error.message, launch.failure?.())
              : error;
      for (const off of running.unsubscribe) off();
      this.reportDiagnostic({
        type: 'step',
        step: 'terminate',
        state: 'STARTED',
      });
      let terminateFailed = false;
      await launch.terminate().catch(() => {
        terminateFailed = true;
        this.reportDiagnostic({
          type: 'step',
          step: 'terminate',
          state: 'REJECTED',
        });
      });
      if (!terminateFailed)
        this.reportDiagnostic({
          type: 'step',
          step: 'terminate',
          state: 'RESOLVED',
        });
      this.reportDiagnostic({
        type: 'step',
        step: 'proxyClose',
        origin: 'launch-failure',
        state: 'STARTED',
      });
      try {
        await proxy.close();
        this.reportDiagnostic({
          type: 'step',
          step: 'proxyClose',
          origin: 'launch-failure',
          state: 'RESOLVED',
        });
      } catch (error) {
        this.reportDiagnostic({
          type: 'step',
          step: 'proxyClose',
          origin: 'launch-failure',
          state: 'REJECTED',
        });
        throw error;
      }
      const reason = `launch failed: ${errorMessage(failure)}`;
      if (failure instanceof BrowserHostExitedError) {
        this.exitFailure = failure.failure;
        this.options.onEvent?.({
          kind: 'launch-failed',
          reason: failure.reason,
          ...(failure.failure ? { failure: failure.failure } : {}),
        });
      }
      this.markExited(reason);
      throw failure;
    }
  }

  private async verifyWebRtcPolicy(running: Running): Promise<void> {
    const transport = running.launch.transport;
    let targetId: string | undefined;
    let verified = false;
    let checking = true;
    const unsubscribe: (() => void)[] = [];
    const closeProbe = async () => {
      if (!targetId) return;
      const closing = targetId;
      this.closeDiagnostic(closing, 'policy-cleanup', 'sent');
      await withTimeout(
        transport.send('Target.closeTarget', { targetId: closing }),
        1000,
        'Preview policy target cleanup',
      );
      this.closeDiagnostic(closing, 'policy-cleanup', 'answered');
      running.created.delete(closing);
      const timer = running.pendingUntracked.get(closing);
      if (timer) clearTimeout(timer);
      running.pendingUntracked.delete(closing);
      targetId = undefined;
    };
    try {
      type Preference = 'ip_handling_policy' | 'ip_handling_url';
      const openProbe = async (preference: Preference) => {
        const url = `chrome://prefs-internals/webrtc.${preference}`;
        running.creating++;
        try {
          ({ targetId } = await transport.send<{ targetId: string }>(
            'Target.createTarget',
            { url },
          ));
          running.created.add(targetId);
        } finally {
          running.creating--;
        }
        if (!checking) throw new Error('Preview policy probe expired');
        const { sessionId } = await transport.send<{ sessionId: string }>(
          'Target.attachToTarget',
          { targetId, flatten: true },
        );
        if (!checking) throw new Error('Preview policy probe expired');
        this.linkDiagnosticTarget(targetId, sessionId);
        return { preference, url, sessionId };
      };
      const readPreference = async ({
        preference,
        url,
        sessionId,
      }: Awaited<ReturnType<typeof openProbe>>) => {
        type Frame = {
          id: string;
          loaderId: string;
          url: string;
          parentId?: unknown;
        };
        let snapshotReceived = false;
        let latestCommit: Frame | undefined;
        let document: Frame | undefined;
        let replaced = false;
        let resolveCommit!: (frame: Frame) => void;
        const committed = new Promise<Frame>((resolve) => {
          resolveCommit = resolve;
        });
        const observe = (value: unknown) => {
          if (!value || typeof value !== 'object') return;
          const candidate = value as Partial<Frame>;
          if (
            candidate.parentId !== undefined ||
            typeof candidate.id !== 'string' ||
            typeof candidate.loaderId !== 'string' ||
            !candidate.id ||
            !candidate.loaderId ||
            typeof candidate.url !== 'string'
          )
            return;
          const frame: Frame = {
            id: candidate.id,
            loaderId: candidate.loaderId,
            url: candidate.url,
          };
          if (document) {
            if (
              frame.id !== document.id ||
              frame.loaderId !== document.loaderId ||
              frame.url !== document.url
            )
              replaced = true;
            return;
          }
          latestCommit = frame;
          if (snapshotReceived && frame.url === url) {
            document = frame;
            resolveCommit(frame);
          }
        };
        unsubscribe.push(
          transport.on('Page.frameNavigated', (params, session) => {
            if (session === sessionId)
              observe((params as { frame?: unknown })?.frame);
          }),
          transport.on('Page.frameDetached', (params, session) => {
            if (
              session === sessionId &&
              (params as { frameId?: unknown })?.frameId === document?.id
            )
              replaced = true;
          }),
        );
        await transport.send('Page.enable', {}, sessionId);
        const snapshot = await transport.send<{
          frameTree: { frame: Frame };
        }>('Page.getFrameTree', {}, sessionId);
        snapshotReceived = true;
        // Events can be newer than the snapshot captured by getFrameTree.
        observe(latestCommit ?? snapshot.frameTree.frame);
        const frame = await committed;
        let contextId: number | undefined;
        let worldRequested = false;
        const destroyed = new Set<number>();
        unsubscribe.push(
          transport.on(
            'Runtime.executionContextDestroyed',
            (params, session) => {
              const id = (params as { executionContextId?: unknown })
                ?.executionContextId;
              if (session === sessionId && typeof id === 'number') {
                destroyed.add(id);
                if (id === contextId) replaced = true;
              }
            },
          ),
          transport.on(
            'Runtime.executionContextsCleared',
            (_params, session) => {
              if (session === sessionId && worldRequested) replaced = true;
            },
          ),
        );
        await transport.send('Runtime.enable', {}, sessionId);
        if (replaced) return undefined;
        worldRequested = true;
        const world = await transport.send<{ executionContextId: number }>(
          'Page.createIsolatedWorld',
          { frameId: frame.id, worldName: 'station-preview-policy' },
          sessionId,
        );
        contextId = world.executionContextId;
        if (
          replaced ||
          !Number.isSafeInteger(contextId) ||
          contextId <= 0 ||
          destroyed.has(contextId)
        )
          return undefined;
        const result = await transport.send<{
          result: { value?: { policy?: unknown; urlOverrides?: unknown } };
        }>(
          'Runtime.callFunctionOn',
          {
            // This internal page reports resolved values, including managed policy.
            // Return only the network-policy fields, never the full preference dump.
            functionDeclaration: WEBRTC_PREFERENCE_READ,
            arguments: [{ value: url }, { value: preference }],
            returnByValue: true,
            awaitPromise: true,
            executionContextId: contextId,
          },
          sessionId,
        );
        return replaced ? undefined : result.result.value;
      };
      // Creating the first renderer can consume the entire verification
      // window on a cold launch. Bound that work separately. Both preference
      // reads still share three seconds before any authored page may open.
      const first = await withTimeout(
        openProbe('ip_handling_policy'),
        5_000,
        'Preview policy target startup',
      );
      const check = async () => {
        const policy = await readPreference(first);
        if (!checking || policy?.policy !== 'disable_non_proxied_udp')
          return false;
        await closeProbe();
        if (!checking) return false;
        const overrides = await readPreference(
          await openProbe('ip_handling_url'),
        );
        return overrides?.urlOverrides === false;
      };
      verified = await withTimeout(
        check(),
        3_000,
        'Preview effective WebRTC policy',
      );
    } catch {
      verified = false;
    } finally {
      checking = false;
      for (const off of unsubscribe) off();
      if (targetId) {
        const closing = targetId;
        try {
          await closeProbe();
        } catch {
          verified = false;
        } finally {
          running.created.delete(closing);
          const timer = running.pendingUntracked.get(closing);
          if (timer) clearTimeout(timer);
          running.pendingUntracked.delete(closing);
        }
      }
    }
    if (!verified)
      throw new BrowserHostPolicyError(
        'preview startup',
        'webrtc-policy-unverified',
      );
  }

  private async installBrowserEnforcement(running: Running): Promise<void> {
    const transport = running.launch.transport;
    await transport.send('Browser.setDownloadBehavior', {
      behavior: 'deny',
      eventsEnabled: true,
    });
    for (const name of MANDATORY_DENIED_PERMISSIONS) {
      await transport.send('Browser.setPermission', {
        permission: { name },
        setting: 'denied',
      });
    }
    for (const name of BEST_EFFORT_DENIED_PERMISSIONS) {
      await transport
        .send('Browser.setPermission', {
          permission: { name },
          setting: 'denied',
        })
        .catch((error: Error) =>
          this.options.onEvent?.({
            kind: 'permission-deny-skipped',
            permission: name,
            error: error.message,
          }),
        );
    }
    running.unsubscribe.push(
      transport.on('Fetch.requestPaused', (params) =>
        this.onRequestPaused(running, params),
      ),
      transport.on('Target.targetCreated', (params) =>
        this.onTargetSeen(running, params),
      ),
      transport.on('Target.targetDestroyed', (params) => {
        const targetId = (params as { targetId?: unknown })?.targetId;
        if (typeof targetId !== 'string') return;
        this.closeDiagnostic(targetId, 'unknown', 'destroyed');
        running.closing.delete(targetId);
        running.destroyed.add(targetId);
        if (running.destroyed.size > DESTROYED_TARGET_MEMORY)
          running.destroyed.delete(running.destroyed.values().next().value!);
        clearTimeout(running.pendingUntracked.get(targetId));
        running.pendingUntracked.delete(targetId);
        const target = running.targets.get(targetId);
        target?.unsubscribe();
        running.targets.delete(targetId);
        running.created.delete(targetId);
        if (target)
          for (const listener of this.targetClosedListeners) listener(targetId);
      }),
      transport.on('Target.targetInfoChanged', (params) => {
        this.onTargetSeen(running, params);
        const info = (
          params as { targetInfo?: { targetId?: unknown; title?: unknown } }
        )?.targetInfo;
        if (typeof info?.targetId !== 'string') return;
        this.emitTitle(running, info.targetId, info.title);
      }),
    );
    await transport.send('Fetch.enable', {
      patterns: [
        { urlPattern: '*', resourceType: 'Document', requestStage: 'Request' },
        ...stationSelfFetchPatterns(this.options.egressPolicy.listeners()).map(
          (urlPattern) => ({ urlPattern, requestStage: 'Request' }),
        ),
      ],
    });
    await transport.send('Target.setDiscoverTargets', { discover: true });
    // Any page present at launch was not created by this host.
    const { targetInfos } = await transport.send<{
      targetInfos?: Array<{ targetId: string; type: string; url: string }>;
    }>('Target.getTargets');
    for (const info of targetInfos ?? []) {
      if (info.type !== 'page') continue;
      this.closeDiagnostic(info.targetId, 'startup-scan', 'sent');
      await transport.send('Target.closeTarget', { targetId: info.targetId });
      this.closeDiagnostic(info.targetId, 'startup-scan', 'answered');
      this.options.onEvent?.({
        kind: 'untracked-target-closed',
        targetId: info.targetId,
        url: info.url,
      });
    }
  }

  private async loadServedDocument(
    running: Running,
    targetId: string,
    sessionId: string,
    document: string,
  ): Promise<void> {
    const transport = running.launch.transport;
    running.served.set(targetId, document);
    let off = () => {};
    try {
      const loaded = new Promise<void>((resolve) => {
        off = transport.on('Page.loadEventFired', (_params, eventSessionId) => {
          if (eventSessionId === sessionId) resolve();
        });
      });
      const navigated = await transport.send<{ errorText?: string }>(
        'Page.navigate',
        { url: SERVED_DOCUMENT_URL },
        sessionId,
      );
      if (navigated?.errorText)
        throw new Error(`Served document failed: ${navigated.errorText}`);
      await Promise.race([
        loaded,
        transport.closed.then(() => {
          throw new Error('Browser closed while loading a served document');
        }),
      ]);
    } finally {
      off();
      running.served.delete(targetId);
    }
  }

  private onRequestPaused(running: Running, params: unknown): void {
    const p = params as {
      requestId: string;
      request: { url: string };
      resourceType: string;
      frameId?: string;
    };
    const transport = running.launch.transport;
    const served =
      p.resourceType === 'Document' &&
      p.request.url === SERVED_DOCUMENT_URL &&
      p.frameId !== undefined
        ? running.served.get(p.frameId)
        : undefined;
    if (served !== undefined && p.frameId !== undefined) {
      running.served.delete(p.frameId);
      void transport
        .send('Fetch.fulfillRequest', {
          requestId: p.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'text/html; charset=utf-8' },
            { name: 'Referrer-Policy', value: 'no-referrer' },
          ],
          body: Buffer.from(served, 'utf8').toString('base64'),
        })
        .catch(() => {});
      return;
    }
    const decision = decidePausedRequest(
      { url: p.request.url, resourceType: p.resourceType, frameId: p.frameId },
      {
        stationListeners: this.options.egressPolicy.listeners(),
        interfaceAddresses: this.options.egressPolicy.interfaceAddresses(),
        popupFrameIds: new Set(
          [...running.popups.entries()]
            .filter(
              ([id, popup]) => !popup.folded || running.popupAdoptions.has(id),
            )
            .map(([id]) => id),
        ),
      },
    );
    if (
      decision.action === 'fail' &&
      decision.reason === 'popup' &&
      this.popupListener &&
      p.frameId &&
      isAllowedBrowserUrl(p.request.url)
    ) {
      this.foldPopup(running, p.frameId, p.request.url);
      const adoption = running.popupAdoptions.get(p.frameId);
      void Promise.resolve(adoption)
        .then((accepted) =>
          transport.send(
            accepted ? 'Fetch.continueRequest' : 'Fetch.failRequest',
            {
              requestId: p.requestId,
              ...(accepted ? {} : { errorReason: 'BlockedByClient' }),
            },
          ),
        )
        .catch(() => {});
      return;
    }
    if (decision.action === 'continue') {
      void transport
        .send('Fetch.continueRequest', { requestId: p.requestId })
        .catch(() => {});
      return;
    }
    void transport
      .send('Fetch.failRequest', {
        requestId: p.requestId,
        errorReason: 'BlockedByClient',
      })
      .catch(() => {});
    this.options.onEvent?.({
      kind: 'request-blocked',
      reason: decision.reason,
      url: p.request.url,
    });
    if (decision.reason === 'popup' && p.frameId)
      this.foldPopup(running, p.frameId, p.request.url);
  }

  private onTargetSeen(running: Running, params: unknown): void {
    const info = (params as { targetInfo?: Record<string, unknown> })
      .targetInfo;
    if (info?.type !== 'page' || typeof info.targetId !== 'string') return;
    const targetId = info.targetId;
    if (
      running.targets.has(targetId) ||
      running.created.has(targetId) ||
      running.closing.has(targetId)
    )
      return;
    // Chromium can report a target's info after it was destroyed; it is gone.
    if (running.destroyed.has(targetId)) return;
    const url = typeof info.url === 'string' ? info.url : '';
    let popup = running.popups.get(targetId);
    if (!popup) {
      // Chromium reports openerId even for noopener windows (verified on
      // Chrome 153). Should a build omit it, the opener's main frame id,
      // which equals its target id, still identifies the opener.
      const opener =
        typeof info.openerId === 'string'
          ? info.openerId
          : typeof info.openerFrameId === 'string' &&
              running.targets.has(info.openerFrameId)
            ? info.openerFrameId
            : undefined;
      if (!opener || !running.targets.has(opener)) {
        this.checkUntracked(running, targetId, url);
        return;
      }
      popup = { openerTargetId: opener, folded: false };
      running.popups.set(targetId, popup);
      // A popup opened without a URL (or that never reports one) is closed
      // after a grace period rather than left running unobserved.
      popup.timer = setTimeout(
        () => this.foldPopup(running, targetId, undefined),
        POPUP_URL_GRACE_MS,
      );
    }
    if (url !== '' && url !== ABOUT_BLANK)
      this.foldPopup(running, targetId, url);
  }

  /**
   * A page target this host did not create and that is not a popup of one of
   * its targets (the launch tab, an extension page, a view-source: tab) is
   * closed: no unobserved page may live in the browser.
   */
  private checkUntracked(
    running: Running,
    targetId: string,
    url: string,
  ): void {
    const ours = () =>
      running.created.has(targetId) ||
      running.targets.has(targetId) ||
      running.popups.has(targetId);
    if (ours() || running.pendingUntracked.has(targetId)) return;
    const check = () => {
      running.pendingUntracked.delete(targetId);
      if (ours()) return;
      if (running.creating > 0) {
        // One of our own creates may still be answering with this id.
        running.pendingUntracked.set(
          targetId,
          setTimeout(check, UNTRACKED_TARGET_GRACE_MS),
        );
        return;
      }
      this.closeDiagnostic(targetId, 'untracked-grace', 'sent');
      void running.launch.transport
        .send('Target.closeTarget', { targetId })
        .catch(() => {});
      this.options.onEvent?.({
        kind: 'untracked-target-closed',
        targetId,
        url,
      });
    };
    running.pendingUntracked.set(
      targetId,
      setTimeout(check, UNTRACKED_TARGET_GRACE_MS),
    );
  }

  private foldPopup(
    running: Running,
    popupId: string,
    url: string | undefined,
  ): void {
    const popup = running.popups.get(popupId);
    if (!popup || popup.folded) return;
    popup.folded = true;
    if (popup.timer) clearTimeout(popup.timer);
    if (this.popupListener) {
      // The popup's own document request stays paused until the popup is
      // admitted or refused (`admitted`), never until its whole setup is
      // done: Page.enable on the popup is not answered while that request
      // is held, so waiting on it deadlocked every adoption.
      let admit!: (accepted: boolean) => void;
      const admitted = new Promise<boolean>((resolve) => {
        admit = resolve;
      });
      const attempt: PopupAttempt = {
        admit: (accepted) => admit(accepted),
        abandoned: false,
        release: () => {},
      };
      const adoption = withTimeout(
        this.adoptPopup(running, popupId, popup.openerTargetId, url, attempt),
        this.options.popupAdoptionTimeoutMs ?? POPUP_ADOPTION_TIMEOUT_MS,
        'popup adoption',
      ).catch(async () => {
        attempt.abandoned = true;
        attempt.release();
        await this.closeTarget(popupId, 'popup-fold').catch(() => {});
        return false;
      });
      // A refusal or failure before admission fails the held request.
      void adoption.then((accepted) => admit(accepted));
      running.popupAdoptions.set(popupId, admitted);
      void adoption.finally(() => {
        running.popups.delete(popupId);
        running.popupAdoptions.delete(popupId);
      });
      return;
    }
    const transport = running.launch.transport;
    this.closeDiagnostic(popupId, 'popup-fold', 'sent');
    void transport
      .send('Target.closeTarget', { targetId: popupId })
      .catch(() => {});
    const opener = running.targets.get(popup.openerTargetId);
    const target =
      url !== undefined && isAllowedBrowserUrl(url) && url !== ABOUT_BLANK
        ? url
        : undefined;
    if (opener && target) {
      void transport
        .send('Page.navigate', { url: target }, opener.sessionId)
        .catch(() => {});
    }
    this.options.onEvent?.({
      kind: 'popup-folded',
      openerTargetId: popup.openerTargetId,
      url: target,
    });
    // Keep the folded record briefly so late events for it are ignored.
    setTimeout(
      () => running.popups.delete(popupId),
      POPUP_URL_GRACE_MS,
    ).unref?.();
  }

  private async adoptPopup(
    running: Running,
    targetId: string,
    openerTargetId: string,
    url: string | undefined,
    attempt: PopupAttempt,
  ): Promise<boolean> {
    const opener = running.targets.get(openerTargetId);
    if (
      !opener ||
      !url ||
      !isAllowedBrowserUrl(url) ||
      running.targets.size + running.creating >= BROWSER_PANE_TAB_LIMIT
    ) {
      await this.closeTarget(targetId, 'popup-fold');
      return false;
    }
    const transport = running.launch.transport;
    running.creating += 1;
    let holding = true;
    attempt.release = () => {
      if (!holding) return;
      holding = false;
      running.creating -= 1;
    };
    try {
      const { sessionId } = await transport.send<{ sessionId: string }>(
        'Target.attachToTarget',
        { targetId, flatten: true },
      );
      if (attempt.abandoned) return false;
      this.linkDiagnosticTarget(targetId, sessionId);
      const unsubscribe = this.watchTarget(running, targetId, sessionId);
      running.targets.set(targetId, {
        sessionId,
        unsubscribe,
        viewport: { ...opener.viewport },
      });
      if (
        attempt.abandoned ||
        this.running !== running ||
        running.targets.get(openerTargetId) !== opener ||
        !running.targets.has(targetId) ||
        !this.popupListener?.(
          openerTargetId,
          { targetId, cdpSessionId: sessionId },
          url,
        )
      ) {
        await this.closeTarget(targetId);
        return false;
      }
      // Admitted: its document request may load now, and the setup below
      // (which needs that document) is answered.
      attempt.admit(true);
      await transport.send('Page.enable', {}, sessionId);
      if (this.options.faviconEnabled?.() === true)
        await transport.send(
          'Network.enable',
          { maxTotalBufferSize: 262144, maxResourceBufferSize: 32768 },
          sessionId,
        );
      await transport.send(
        'Emulation.setDeviceMetricsOverride',
        { ...opener.viewport, mobile: opener.viewport.mobile === true },
        sessionId,
      );
      if (opener.viewport.mobile)
        await transport.send(
          'Emulation.setTouchEmulationEnabled',
          { enabled: true },
          sessionId,
        );
      return !attempt.abandoned;
    } finally {
      attempt.release();
    }
  }

  private emitTitle(running: Running, targetId: string, title: unknown): void {
    if (typeof title !== 'string' || !running.targets.has(targetId)) return;
    for (const listener of this.titleListeners)
      listener(targetId, title.slice(0, 300));
  }

  private watchTarget(
    running: Running,
    targetId: string,
    sessionId: string,
  ): () => void {
    const transport = running.launch.transport;
    // Chromium reports a parsed <title> in no targetInfoChanged event (only
    // the URL placeholder at commit and later script changes), so the title
    // is read back once the document has parsed and again at load.
    const readTitle = (_: unknown, eventSessionId?: string) => {
      if (eventSessionId !== sessionId) return;
      void transport
        .send<{ targetInfo?: { title?: unknown } }>('Target.getTargetInfo', {
          targetId,
        })
        .then(({ targetInfo }) =>
          this.emitTitle(running, targetId, targetInfo?.title),
        )
        .catch(() => {});
    };
    let iconNetworkEnabled = this.options.faviconEnabled?.() === true;
    let documentUrl = '';
    let iconUrl = '';
    let documentVersion = 0;
    const responses = new Map<
      string,
      { requestId: string; mime: string; size?: number }
    >();
    let lastIcon: string | undefined;
    const emitIcon = (icon: string | undefined) => {
      if (icon === lastIcon) return;
      if (this.running !== running || !running.targets.has(targetId)) return;
      lastIcon = icon;
      for (const listener of this.faviconListeners) listener(targetId, icon);
    };
    const publishIcon = async () => {
      if (this.options.faviconEnabled?.() !== true) return;
      const version = documentVersion;
      const candidate = responses.get(iconUrl);
      if (!candidate || candidate.size === undefined || candidate.size > 32768)
        return;
      try {
        const result = await transport.send<{
          body: string;
          base64Encoded: boolean;
        }>(
          'Network.getResponseBody',
          { requestId: candidate.requestId },
          sessionId,
        );
        if (
          this.options.faviconEnabled?.() !== true ||
          !result.base64Encoded ||
          result.body.length > 43692 ||
          documentVersion !== version ||
          responses.get(iconUrl) !== candidate
        )
          return;
        const bytes = Buffer.from(result.body, 'base64');
        if (bytes.length === 0 || bytes.length > 32768) return;
        const png = bytes
          .subarray(0, 8)
          .equals(Buffer.from('89504e470d0a1a0a', 'hex'));
        const jpeg =
          bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
        const gif =
          bytes.subarray(0, 6).toString('ascii') === 'GIF87a' ||
          bytes.subarray(0, 6).toString('ascii') === 'GIF89a';
        const ico = bytes.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]));
        const webp =
          bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
          bytes.subarray(8, 12).toString('ascii') === 'WEBP';
        const mime = png
          ? 'image/png'
          : jpeg
            ? 'image/jpeg'
            : gif
              ? 'image/gif'
              : ico
                ? 'image/x-icon'
                : webp
                  ? 'image/webp'
                  : undefined;
        if (mime) emitIcon(`data:${mime};base64,${bytes.toString('base64')}`);
      } catch {
        /* The bounded Chromium resource buffer may have evicted it. */
      }
    };
    const offIconNavigation = transport.on(
      'Page.frameNavigated',
      (params, eventSession) => {
        if (eventSession !== sessionId) return;
        const frame = (
          params as { frame?: { url?: string; parentId?: string } }
        ).frame;
        if (!frame?.url || frame.parentId !== undefined) return;
        documentVersion++;
        responses.clear();
        if (!iconNetworkEnabled && this.options.faviconEnabled?.() === true) {
          iconNetworkEnabled = true;
          void transport
            .send(
              'Network.enable',
              { maxTotalBufferSize: 262144, maxResourceBufferSize: 32768 },
              sessionId,
            )
            .catch(() => {
              iconNetworkEnabled = false;
            });
        }
        documentUrl = frame.url;
        try {
          iconUrl = new URL('/favicon.ico', documentUrl).href;
        } catch {
          iconUrl = '';
        }
        emitIcon(undefined);
      },
    );
    const offIconResponse = transport.on(
      'Network.responseReceived',
      (params, eventSession) => {
        if (
          eventSession !== sessionId ||
          this.options.faviconEnabled?.() !== true
        )
          return;
        const event = params as {
          requestId?: string;
          response?: { url?: string; mimeType?: string };
        };
        const url = event.response?.url;
        const mime = event.response?.mimeType;
        if (
          !url ||
          !event.requestId ||
          !mime ||
          !/^image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon)$/i.test(
            mime,
          )
        )
          return;
        if (responses.size >= 64)
          responses.delete(responses.keys().next().value!);
        responses.set(url, { requestId: event.requestId, mime });
      },
    );
    const offIconFinished = transport.on(
      'Network.loadingFinished',
      (params, eventSession) => {
        if (eventSession !== sessionId) return;
        const event = params as {
          requestId?: string;
          encodedDataLength?: number;
        };
        if (this.options.faviconEnabled?.() !== true) return;
        for (const [url, candidate] of responses) {
          if (candidate.requestId !== event.requestId) continue;
          candidate.size = event.encodedDataLength;
          if (url === iconUrl) void publishIcon();
          break;
        }
      },
    );
    const readIcon = async (_: unknown, eventSession?: string) => {
      if (
        eventSession !== sessionId ||
        !documentUrl ||
        this.options.faviconEnabled?.() !== true
      )
        return;
      const version = documentVersion;
      try {
        const { root } = await transport.send<{ root: { nodeId: number } }>(
          'DOM.getDocument',
          {},
          sessionId,
        );
        const { nodeId } = await transport.send<{ nodeId: number }>(
          'DOM.querySelector',
          { nodeId: root.nodeId, selector: 'link[rel~="icon"][href]' },
          sessionId,
        );
        if (nodeId) {
          const { attributes } = await transport.send<{ attributes: string[] }>(
            'DOM.getAttributes',
            { nodeId },
            sessionId,
          );
          const index = attributes.indexOf('href');
          if (version !== documentVersion) return;
          if (index >= 0 && attributes[index + 1])
            iconUrl = new URL(attributes[index + 1], documentUrl).href;
        }
        await publishIcon();
      } catch {
        /* An icon is optional, and the document can navigate while read. */
      }
    };
    const offIconLoaded = transport.on('Page.loadEventFired', readIcon);
    const offParsed = transport.on('Page.domContentEventFired', readTitle);
    const offLoaded = transport.on('Page.loadEventFired', readTitle);
    const offCommitted = this.watchCommittedUrls(running, targetId, sessionId);
    const offMainWorld = this.watchMainWorld(running, targetId, sessionId);
    return () => {
      offMainWorld();
      offIconNavigation();
      offIconResponse();
      offIconFinished();
      offIconLoaded();
      offParsed();
      offLoaded();
      offCommitted();
    };
  }

  /**
   * Track the main frame's page-world script context from `Runtime` events.
   * Subscribed at attach, before anyone can enable `Runtime` on the session,
   * so the enable's report of existing contexts is never missed. A context
   * is forgotten when it is destroyed or cleared, so a navigation never
   * leaves a stale one here for longer than its events take to arrive (and
   * a stale one names a context the browser no longer runs anything in).
   */
  private watchMainWorld(
    running: Running,
    targetId: string,
    sessionId: string,
  ): () => void {
    const transport = running.launch.transport;
    const forget = () => running.mainWorlds.delete(targetId);
    const offs = [
      transport.on('Runtime.executionContextCreated', (params, session) => {
        if (session !== sessionId) return;
        const context = (
          params as {
            context?: {
              id?: unknown;
              uniqueId?: unknown;
              origin?: unknown;
              auxData?: { isDefault?: unknown; frameId?: unknown };
            };
          }
        )?.context;
        // A top-level page's main frame id is its target id.
        if (
          context?.auxData?.isDefault !== true ||
          context.auxData.frameId !== targetId ||
          typeof context.id !== 'number' ||
          typeof context.uniqueId !== 'string' ||
          context.uniqueId === ''
        )
          return;
        running.mainWorlds.set(targetId, {
          id: context.id,
          uniqueId: context.uniqueId,
          // The browser's own report of the context's origin, which a page
          // cannot alter: an opaque origin reads "://".
          origin:
            typeof context.origin === 'string' ? context.origin : undefined,
        });
      }),
      transport.on('Runtime.executionContextDestroyed', (params, session) => {
        if (session !== sessionId) return;
        const current = running.mainWorlds.get(targetId);
        const destroyed = params as {
          executionContextId?: unknown;
          executionContextUniqueId?: unknown;
        };
        if (
          current &&
          (destroyed?.executionContextUniqueId === current.uniqueId ||
            (destroyed?.executionContextUniqueId === undefined &&
              destroyed?.executionContextId === current.id))
        )
          forget();
      }),
      transport.on('Runtime.executionContextsCleared', (_params, session) => {
        if (session === sessionId) forget();
      }),
    ];
    return () => {
      for (const off of offs) off();
      forget();
    };
  }

  private watchCommittedUrls(
    running: Running,
    targetId: string,
    sessionId: string,
  ): () => void {
    const transport = running.launch.transport;
    return transport.on('Page.frameNavigated', (params, eventSessionId) => {
      if (eventSessionId !== sessionId) return;
      const frame = (
        params as { frame?: { id?: string; url?: string; parentId?: string } }
      ).frame;
      if (!frame || typeof frame.url !== 'string') return;
      const subframe = frame.parentId !== undefined;
      if (
        subframe
          ? isAllowedSubframeUrl(frame.url)
          : isAllowedCommittedUrl(frame.url)
      )
        return;
      this.options.onEvent?.({
        kind: 'committed-url-refused',
        targetId,
        url: frame.url,
        frame: subframe ? 'subframe' : 'main',
        outcome: 'replaced-after-commit',
      });
      // data:, blob: and filesystem: documents never touch the network, so
      // the Fetch layer cannot stop them; they are replaced after commit.
      void transport
        .send(
          'Page.navigate',
          {
            url: ABOUT_BLANK,
            ...(subframe && frame.id ? { frameId: frame.id } : {}),
          },
          sessionId,
        )
        .catch(() => {});
    });
  }

  private markExited(reason: string): void {
    if (this.exitReason !== undefined) return;
    this.exitReason = this.shuttingDown ? 'shutdown' : reason;
    const running = this.running;
    this.running = undefined;
    if (running) {
      for (const off of running.unsubscribe) off();
      for (const target of running.targets.values()) target.unsubscribe();
      for (const popup of running.popups.values())
        if (popup.timer) clearTimeout(popup.timer);
      for (const timer of running.pendingUntracked.values())
        clearTimeout(timer);
    }
    const listeners = [...this.exitListeners];
    this.exitListeners.clear();
    const exitReason = this.exitReason;
    for (const listener of listeners) {
      try {
        listener(exitReason);
      } catch {
        // One listener's failure must not hide the exit from the others.
      }
    }
  }

  private ownSession(sessionId: string | undefined): boolean {
    if (sessionId === undefined) return false;
    for (const target of this.running?.targets.values() ?? [])
      if (target.sessionId === sessionId) return true;
    return false;
  }

  private createGuardedTransport(): CdpTransport {
    const host = this;
    const closed = new Promise<void>((resolve) => {
      host.onExit(() => resolve());
    });
    const refuse = (method: string, code: BrowserHostPolicyError['code']) =>
      Promise.reject(new BrowserHostPolicyError(method, code));
    return {
      async send<R = unknown>(
        method: string,
        rawParams?: object,
        sessionId?: string,
      ): Promise<R> {
        // Check and send ONE plain copy: a getter or proxy must not show the
        // checks one value and Chromium another.
        let params: object | undefined;
        try {
          params =
            rawParams === undefined
              ? undefined
              : (JSON.parse(JSON.stringify(rawParams)) as object);
        } catch {
          return refuse(method, 'param-not-allowed');
        }
        if (!PAGE_SESSION_CDP_ALLOWED.has(method))
          return refuse(method, 'host-owned-method');
        if (refusedCdpParam(method, params) !== undefined)
          return refuse(method, 'param-not-allowed');
        const running = host.requireRunning();
        if (!host.ownSession(sessionId))
          return refuse(method, 'foreign-session');
        if (method === 'Page.navigate') {
          const url = (params as { url?: unknown } | undefined)?.url;
          if (typeof url !== 'string' || !isAllowedBrowserUrl(url))
            return refuse(method, 'url-not-allowed');
        }
        if (method === 'Page.navigateToHistoryEntry') {
          const entryId = (params as { entryId?: unknown } | undefined)
            ?.entryId;
          const history = await running.launch.transport.send<{
            entries: Array<{ id: number; url: string }>;
          }>('Page.getNavigationHistory', {}, sessionId);
          const entry = history.entries.find((e) => e.id === entryId);
          if (!entry || !isAllowedBrowserUrl(entry.url))
            return refuse(method, 'url-not-allowed');
        }
        let result: R;
        try {
          result = await running.launch.transport.send<R>(
            method,
            params,
            sessionId,
          );
        } catch (error) {
          if (error instanceof CdpTransportClosedError)
            throw await browserExitAfterPipeClose(running.launch, error);
          throw error;
        }
        if (method === 'Emulation.setDeviceMetricsOverride') {
          const viewport = params as BrowserViewport;
          for (const target of running.targets.values())
            if (target.sessionId === sessionId)
              target.viewport = {
                width: viewport.width,
                height: viewport.height,
                deviceScaleFactor: viewport.deviceScaleFactor,
                mobile: viewport.mobile === true,
              };
        }
        return result;
      },
      // Subscribe after openTarget: before launch there is no channel, and a
      // subscription that silently never fires would read as "no events".
      // Only events from this host's own page sessions are delivered.
      on(event, fn) {
        return host
          .requireRunning()
          .launch.transport.on(event, (params, sessionId) => {
            if (host.ownSession(sessionId)) fn(params, sessionId);
          });
      },
      // The channel belongs to the host; callers end it with shutdown().
      close: async () => {},
      closed,
    };
  }
}
