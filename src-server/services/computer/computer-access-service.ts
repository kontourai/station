import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  COMPUTER_ACCESS_BINDING_TTL_MS,
  COMPUTER_ACCESS_REQUEST_TTL_MS,
  COMPUTER_REASON_MAX_CHARS,
  type ComputerAccessRequest,
  type ComputerAccessStatus,
  type ComputerAgentAction,
  type ComputerAgentIdentity,
  type ComputerBinding,
  type ComputerBindingEndReason,
  type ComputerHostStatus,
  type ComputerPermissionState,
  type ComputerWindow,
  isComputerPid,
  isComputerWindowId,
} from '@kontourai/station-contracts/computer-access';
import type { LiveSurfaceAction } from '@kontourai/station-contracts/live-surface';
import {
  claimAgentControl,
  type LiveSurfaceAuthorizationContext,
  type LiveSurfaceRegistry,
  releaseAgentControl,
} from '../live-surface/registry.js';
import { ComputerLiveSurfaceProducer } from './computer-live-surface-producer.js';
import {
  ComputerAccessError,
  type ComputerActionOutcome,
  type ComputerCapture,
  ComputerWindowDriver,
} from './computer-window-driver.js';
import type {
  CuaDriverLauncher,
  CuaDriverRuntime,
} from './cua-driver-runtime.js';

/** The verified Agent session a call acts for; built only by the agent route. */
export interface ComputerAgentAuthority {
  readonly principalId: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly conversationId: string;
  readonly projectSlug?: string;
}

export interface ComputerAccessServiceOptions {
  stationHome: string;
  launcher: CuaDriverLauncher;
  /** `runDriver` false: locate and check the driver without executing it. */
  probeHost(
    runDriver: boolean,
  ): Promise<Omit<ComputerHostStatus, 'permissions'>>;
  surfaces: Pick<LiveSurfaceRegistry, 'register' | 'get'>;
  /** Whether this request is the operator in person (not an Agent caller). */
  isOperatorRequest(request: Request): Promise<boolean>;
  now?: () => number;
  onError?: (message: string, error: unknown) => void;
}

interface SettingsRecord {
  enabled: boolean;
}

interface LiveBinding {
  record: ComputerBinding;
  principalId: string;
  /** `pid:windowId`, released when the binding ends. */
  target: string;
  /**
   * The Agent's own latest snapshot and the lease fence it was taken
   * under. Typing addresses its rows; any action call consumes it.
   */
  agentSnapshot?: { snapshotId: string; fence: number };
  driver: ComputerWindowDriver;
  unregister: () => Promise<void>;
  timer: ReturnType<typeof setTimeout>;
}

const HOST_CACHE_MS = 30_000;

function toWindow(row: unknown): ComputerWindow | null {
  if (!row || typeof row !== 'object') return null;
  const item = row as Record<string, unknown>;
  if (item.kind === 'window_sharing_indicator') return null;
  const pid = item.pid;
  const rawId = item.window_id;
  const windowId =
    typeof rawId === 'number' && Number.isSafeInteger(rawId)
      ? String(rawId)
      : typeof rawId === 'string'
        ? rawId
        : null;
  if (!isComputerPid(pid) || !isComputerWindowId(windowId)) return null;
  if (!Number.isSafeInteger(Number(windowId))) return null;
  const text = (value: unknown) =>
    typeof value === 'string' ? value.slice(0, 200) : '';
  return {
    pid,
    windowId,
    title: text(item.title),
    app: text(item.app_name ?? item.app ?? item.owner_name ?? item.name),
  };
}

function permission(value: unknown): ComputerPermissionState {
  if (value === true || value === 'granted') return 'granted';
  if (value === false || value === 'denied' || value === 'missing')
    return 'missing';
  return 'unknown';
}

/**
 * Computer access for one personal Station: the operator's opt-in, Agent
 * requests, approved window bindings and their live surfaces. Nothing is
 * persisted except the opt-in and driver path; a restart ends every binding.
 */
export class ComputerAccessService {
  private readonly settingsPath: string;
  private readonly now: () => number;
  private readonly requests = new Map<string, ComputerAccessRequest>();
  private readonly bindings = new Map<string, LiveBinding>();
  private readonly ended: { record: ComputerBinding; principalId: string }[] =
    [];
  private hostCache: {
    at: number;
    runDriver: boolean;
    value: Promise<Omit<ComputerHostStatus, 'permissions'>>;
  } | null = null;
  private permissions: ComputerHostStatus['permissions'] = {
    accessibility: 'unknown',
    screenRecording: 'unknown',
  };
  /** Who each request was made for; kept out of the request record itself. */
  private readonly requestPrincipals = new Map<string, string>();
  private readonly grants = new WeakMap<
    object,
    { bindingId: string; sessionId: string; check: () => Promise<boolean> }
  >();

  constructor(private readonly options: ComputerAccessServiceOptions) {
    this.settingsPath = join(
      options.stationHome,
      'computer-access',
      'settings.json',
    );
    this.now = options.now ?? Date.now;
  }

  // ── settings ─────────────────────────────────────────────────────────────

  private readSettings(): SettingsRecord {
    try {
      const value = JSON.parse(readFileSync(this.settingsPath, 'utf8'));
      return { enabled: value?.enabled === true };
    } catch {
      return { enabled: false };
    }
  }

  private writeSettings(record: SettingsRecord) {
    mkdirSync(join(this.settingsPath, '..'), { recursive: true, mode: 0o700 });
    const temp = `${this.settingsPath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 1, ...record })}\n`, {
      mode: 0o600,
    });
    renameSync(temp, this.settingsPath);
  }

  enabled(): boolean {
    return this.readSettings().enabled;
  }

  async setEnabled(enabled: boolean) {
    this.writeSettings({ enabled });
    this.hostCache = null;
    if (!enabled) await this.endEverything('disabled');
  }

  private async endEverything(reason: ComputerBindingEndReason) {
    for (const request of this.requests.values())
      if (request.state === 'pending') request.state = 'declined';
    await Promise.all(
      [...this.bindings.keys()].map((id) => this.endBinding(id, reason)),
    );
  }

  // ── host status ──────────────────────────────────────────────────────────

  private host(recheck = false) {
    const now = this.now();
    const runDriver = this.enabled();
    if (
      !recheck &&
      this.hostCache &&
      this.hostCache.runDriver === runDriver &&
      now - this.hostCache.at < HOST_CACHE_MS
    )
      return this.hostCache.value;
    const value = this.options.probeHost(runDriver);
    this.hostCache = { at: now, runDriver, value };
    value.catch(() => {
      if (this.hostCache?.value === value) this.hostCache = null;
    });
    return value;
  }

  /** The driver path of a host with no blockers; refuses otherwise. */
  private async readyDriver(): Promise<string> {
    const host = await this.host();
    if (host.blockers.length > 0 || !host.driver.path)
      throw new ComputerAccessError('host-blocked');
    return host.driver.path;
  }

  private async withDiscovery<T>(
    run: (runtime: CuaDriverRuntime) => Promise<T>,
  ): Promise<T> {
    const runtime = await this.options.launcher(
      { kind: 'discovery' },
      await this.readyDriver(),
    );
    try {
      return await run(runtime);
    } finally {
      await runtime.close().catch(() => undefined);
    }
  }

  private async readPermissions(platform: string) {
    try {
      const result = await this.withDiscovery((runtime) =>
        runtime.call('check_permissions', {}),
      );
      const value = result.structured ?? {};
      if (platform === 'darwin')
        this.permissions = {
          accessibility: permission(value.accessibility),
          screenRecording: permission(value.screen_recording),
        };
      else if (platform === 'win32')
        this.permissions = {
          accessibility: permission(value.uia),
          screenRecording: 'unknown',
        };
      else
        this.permissions = {
          accessibility: 'unknown',
          screenRecording: 'unknown',
        };
    } catch (error) {
      this.options.onError?.('computer permission check failed', error);
      this.permissions = {
        accessibility: 'unknown',
        screenRecording: 'unknown',
      };
    }
  }

  async hostStatus(recheck = false): Promise<ComputerHostStatus> {
    const settings = this.readSettings();
    const host = await this.host(recheck);
    if (recheck && settings.enabled && host.blockers.length === 0)
      await this.readPermissions(host.platform);
    const blockers = [...host.blockers];
    if (
      host.platform === 'darwin' &&
      (this.permissions.accessibility === 'missing' ||
        this.permissions.screenRecording === 'missing')
    )
      blockers.push('os-permission-missing');
    return { ...host, blockers, permissions: { ...this.permissions } };
  }

  async status(recheck = false): Promise<ComputerAccessStatus> {
    this.expire();
    const settings = this.readSettings();
    return {
      enabled: settings.enabled,
      host: await this.hostStatus(recheck),
      requests: [...this.requests.values()]
        .filter((request) => request.state === 'pending')
        .map((request) => ({ ...request })),
      bindings: [
        ...[...this.bindings.values()].map((b) => ({ ...b.record })),
        ...this.ended.slice(-10).map((entry) => ({ ...entry.record })),
      ],
    };
  }

  /** Refuse unless the operator opted in and this host can run the driver. */
  private async requireReady() {
    if (!this.enabled())
      throw new ComputerAccessError('computer-access-disabled');
    const host = await this.hostStatus();
    if (host.blockers.length > 0) throw new ComputerAccessError('host-blocked');
  }

  // ── operator: windows, approve, decline, revoke ──────────────────────────

  async listWindows(): Promise<ComputerWindow[]> {
    await this.requireReady();
    const result = await this.withDiscovery((runtime) =>
      runtime.call('list_windows', { on_screen_only: true }),
    );
    if (result.isError) throw new ComputerAccessError('driver-failed');
    const rows = Array.isArray(result.structured?.windows)
      ? (result.structured.windows as unknown[])
      : [];
    return rows
      .map(toWindow)
      .filter((window): window is ComputerWindow => window !== null)
      .slice(0, 200);
  }

  /** `pid:windowId` of every live or being-approved window: one owner each. */
  private readonly targets = new Set<string>();

  private pendingRequest(requestId: string) {
    this.expire();
    const request = this.requests.get(requestId);
    return request &&
      request.state === 'pending' &&
      request.expiresAt > this.now()
      ? request
      : undefined;
  }

  /**
   * The process's on-screen windows right now, unsliced. Input is admitted
   * only while the approved window is its process's single window: real
   * drivers delivered input to a sibling window of the same process.
   */
  private async requireSingleWindow(pid: number, windowId: string) {
    // Unfiltered on purpose: a `pid` argument names an application, which
    // the discovery manifest (display only) refuses as outside its scope.
    const result = await this.withDiscovery((runtime) =>
      runtime.call('list_windows', { on_screen_only: true }),
    );
    if (result.isError) throw new ComputerAccessError('driver-failed');
    const rows = Array.isArray(result.structured?.windows)
      ? (result.structured.windows as unknown[])
      : [];
    const own = rows
      .map(toWindow)
      .filter((window): window is ComputerWindow => window?.pid === pid);
    if (!own.some((window) => window.windowId === windowId))
      throw new ComputerAccessError('window-gone');
    if (own.length > 1)
      throw new ComputerAccessError(
        'multi-window-process',
        'This app has more than one window open. Close its other windows, then try again.',
      );
  }

  async approve(
    requestId: string,
    choice: { pid: number; windowId: string; control: boolean },
  ): Promise<ComputerBinding> {
    if (!this.pendingRequest(requestId))
      throw new ComputerAccessError('not-approved');
    // One owner per window: a second binding would hold its own lease, so a
    // person taking control of one surface would not stop the other.
    const target = `${choice.pid}:${choice.windowId}`;
    if (this.targets.has(target))
      throw new ComputerAccessError(
        'invalid-request',
        'Another Agent session already has this window.',
      );
    this.targets.add(target);
    let driver: ComputerWindowDriver | undefined;
    let unregister: (() => Promise<void>) | undefined;
    let bound = false;
    try {
      await this.requireReady();
      // The window must be one the driver lists right now, never a remembered id.
      const window = (await this.listWindows()).find(
        (candidate) =>
          candidate.pid === choice.pid &&
          candidate.windowId === choice.windowId,
      );
      if (!window) throw new ComputerAccessError('window-gone');
      await this.requireSingleWindow(window.pid, window.windowId);
      const request = this.pendingRequest(requestId);
      if (!request) throw new ComputerAccessError('not-approved');
      const control = choice.control && request.wantsControl;
      const runtime = await this.options.launcher(
        {
          kind: 'window',
          pid: window.pid,
          windowId: Number(window.windowId),
          control,
        },
        await this.readyDriver(),
      );
      driver = new ComputerWindowDriver(
        runtime,
        window.pid,
        Number(window.windowId),
      );
      await driver.capture();
      const bindingId = randomUUID();
      const surfaceId = `computer:${bindingId}`;
      const live = driver;
      const watcher = new ComputerWindowDriver(
        runtime,
        window.pid,
        Number(window.windowId),
        'watcher',
      );
      const producer = new ComputerLiveSurfaceProducer(
        surfaceId,
        watcher,
        watcher,
        () => this.bindings.get(bindingId)?.record.rights.control === true,
        (code) =>
          void this.endBinding(
            bindingId,
            code === 'window-gone' ? 'window-gone' : 'driver-failed',
          ),
        () => this.requireSingleWindow(window.pid, window.windowId),
      );
      unregister = this.options.surfaces.register(producer, {
        authorize: (principal, _surfaceId, action, context) =>
          this.authorizeSurface(bindingId, principal, action, context),
      });
      // Final synchronous check after every await: still pending, unexpired,
      // enabled, and made for a recorded principal.
      const principalId = this.requestPrincipals.get(requestId);
      if (
        this.pendingRequest(requestId) !== request ||
        !principalId ||
        !this.enabled()
      )
        throw new ComputerAccessError('not-approved');
      const now = this.now();
      const record: ComputerBinding = {
        bindingId,
        surfaceId,
        agent: { ...request.agent },
        window,
        rights: { observe: true, control },
        createdAt: now,
        expiresAt: now + COMPUTER_ACCESS_BINDING_TTL_MS,
        state: 'active',
      };
      const timer = setTimeout(
        () => void this.endBinding(bindingId, 'expired'),
        COMPUTER_ACCESS_BINDING_TTL_MS,
      );
      timer.unref?.();
      this.bindings.set(bindingId, {
        record,
        principalId,
        target,
        driver: live,
        unregister,
        timer,
      });
      bound = true;
      runtime.onClosed(() => void this.endBinding(bindingId, 'driver-failed'));
      // Station stopping disposes the registry: close the driver with it.
      this.options.surfaces
        .get(surfaceId)
        ?.onDispose(() => this.endBinding(bindingId, 'restart'));
      request.state = 'approved';
      request.bindingId = bindingId;
      return { ...record };
    } finally {
      if (!bound) {
        this.targets.delete(target);
        await unregister?.().catch(() => undefined);
        await driver?.close().catch(() => undefined);
      }
    }
  }

  decline(requestId: string) {
    const request = this.requests.get(requestId);
    if (request?.state !== 'pending') return false;
    request.state = 'declined';
    return true;
  }

  async revoke(bindingId: string) {
    if (!this.bindings.has(bindingId)) return false;
    await this.endBinding(bindingId, 'revoked');
    return true;
  }

  private async endBinding(
    bindingId: string,
    reason: ComputerBindingEndReason,
  ) {
    const live = this.bindings.get(bindingId);
    if (!live) return;
    this.bindings.delete(bindingId);
    this.targets.delete(live.target);
    clearTimeout(live.timer);
    live.record.state = 'ended';
    live.record.endReason = reason;
    this.ended.push({
      record: { ...live.record },
      principalId: live.principalId,
    });
    if (this.ended.length > 20) this.ended.shift();
    try {
      await live.unregister();
    } catch (error) {
      this.options.onError?.('computer surface unregister failed', error);
    }
    await live.driver.close().catch(() => undefined);
  }

  private expire() {
    const now = this.now();
    for (const request of this.requests.values())
      if (request.state === 'pending' && request.expiresAt <= now)
        request.state = 'expired';
    for (const [id, request] of this.requests)
      if (request.state !== 'pending' && request.expiresAt + 60_000 <= now) {
        this.requests.delete(id);
        this.requestPrincipals.delete(id);
      }
  }

  /** Who may watch, take control of, or drive a binding's surface. */
  private async authorizeSurface(
    bindingId: string,
    principal: string,
    action: LiveSurfaceAction,
    context?: LiveSurfaceAuthorizationContext,
  ): Promise<boolean> {
    const live = this.bindings.get(bindingId);
    if (!live || !this.enabled()) return false;
    if (context?.agentGrant !== undefined) {
      const grant = this.grants.get(context.agentGrant);
      return (
        !!grant &&
        grant.bindingId === bindingId &&
        live.principalId === principal &&
        action !== 'view' &&
        live.record.rights.control &&
        (await grant.check())
      );
    }
    // A person: only the operator, in person, from an authenticated request.
    return (
      !!context?.request &&
      (await this.options.isOperatorRequest(context.request))
    );
  }

  // ── Agent side ───────────────────────────────────────────────────────────

  private identity(authority: ComputerAgentAuthority): ComputerAgentIdentity {
    return {
      sessionId: authority.sessionId,
      conversationId: authority.conversationId,
      projectId: authority.projectId,
      ...(authority.projectSlug ? { projectSlug: authority.projectSlug } : {}),
    };
  }

  /** Same session, Project, conversation AND principal: never metadata alone. */
  private owns(
    identity: ComputerAgentIdentity,
    principalId: string | undefined,
    authority: ComputerAgentAuthority,
  ) {
    return (
      principalId === authority.principalId &&
      identity.sessionId === authority.sessionId &&
      identity.projectId === authority.projectId &&
      identity.conversationId === authority.conversationId
    );
  }

  private bindingFor(authority: ComputerAgentAuthority, bindingId?: string) {
    for (const live of this.bindings.values())
      if (
        (bindingId === undefined || live.record.bindingId === bindingId) &&
        this.owns(live.record.agent, live.principalId, authority)
      )
        return live;
    return undefined;
  }

  private pendingFor(authority: ComputerAgentAuthority) {
    this.expire();
    return [...this.requests.values()].find(
      (request) =>
        request.state === 'pending' &&
        this.owns(
          request.agent,
          this.requestPrincipals.get(request.requestId),
          authority,
        ),
    );
  }

  async request(
    authority: ComputerAgentAuthority,
    input: { wantsControl: boolean; reason?: string },
  ) {
    await this.requireReady();
    const existing = this.bindingFor(authority);
    if (existing)
      return { state: 'approved' as const, binding: { ...existing.record } };
    const pending = this.pendingFor(authority);
    if (pending) return { state: 'pending' as const, request: { ...pending } };
    const now = this.now();
    const request: ComputerAccessRequest = {
      requestId: randomUUID(),
      agent: this.identity(authority),
      wantsControl: input.wantsControl,
      ...(input.reason
        ? { reason: input.reason.slice(0, COMPUTER_REASON_MAX_CHARS) }
        : {}),
      createdAt: now,
      expiresAt: now + COMPUTER_ACCESS_REQUEST_TTL_MS,
      state: 'pending',
    };
    this.requests.set(request.requestId, request);
    this.requestPrincipals.set(request.requestId, authority.principalId);
    return { state: 'pending' as const, request: { ...request } };
  }

  /** The session's own binding and pending request, for `computer_status`. */
  agentStatus(authority: ComputerAgentAuthority) {
    const live = this.bindingFor(authority);
    const pending = this.pendingFor(authority);
    const lastEnded = [...this.ended]
      .reverse()
      .find((entry) =>
        this.owns(entry.record.agent, entry.principalId, authority),
      );
    return {
      enabled: this.enabled(),
      ...(live ? { binding: { ...live.record } } : {}),
      ...(pending ? { request: { ...pending } } : {}),
      ...(!live && lastEnded ? { lastEnded: { ...lastEnded.record } } : {}),
    };
  }

  private requireBinding(authority: ComputerAgentAuthority, bindingId: string) {
    const live = this.bindingFor(authority, bindingId);
    if (live && live.record.expiresAt > this.now()) return live;
    if (live) {
      void this.endBinding(bindingId, 'expired');
      throw new ComputerAccessError('binding-ended');
    }
    const ended = this.ended.find(
      (entry) => entry.record.bindingId === bindingId,
    );
    if (ended && this.owns(ended.record.agent, ended.principalId, authority))
      throw new ComputerAccessError(
        ended.record.endReason === 'window-gone'
          ? 'window-gone'
          : 'binding-ended',
      );
    throw new ComputerAccessError('not-approved');
  }

  /** Synchronous: still this live, unexpired binding of an enabled Station. */
  private stillLive(bindingId: string, live: LiveBinding) {
    return (
      this.bindings.get(bindingId) === live &&
      live.record.expiresAt > this.now() &&
      this.enabled()
    );
  }

  private surface(live: LiveBinding) {
    const entry = this.options.surfaces.get(live.record.surfaceId);
    if (!entry) throw new ComputerAccessError('binding-ended');
    return entry;
  }

  async screenshot(
    authority: ComputerAgentAuthority,
    bindingId: string,
    recheck: () => Promise<boolean>,
  ): Promise<{ binding: ComputerBinding; capture: ComputerCapture }> {
    await this.requireReady();
    const live = this.requireBinding(authority, bindingId);
    const entry = this.surface(live);
    const before = entry.lease.snapshot();
    if (before.holder?.kind === 'human')
      throw new ComputerAccessError('human-in-control');
    const capture = await this.captureOrEnd(live);
    if (!(await recheck())) throw new ComputerAccessError('interrupted');
    // After the last await: drop the picture if anyone took (even briefly)
    // control, the binding changed, or it expired while capturing.
    const after = entry.lease.snapshot();
    if (after.holder?.kind === 'human')
      throw new ComputerAccessError('human-in-control');
    if (
      after.fence !== before.fence ||
      after.epoch !== before.epoch ||
      !this.stillLive(bindingId, live) ||
      this.options.surfaces.get(live.record.surfaceId) !== entry
    )
      throw new ComputerAccessError('interrupted');
    if (capture.snapshotId)
      live.agentSnapshot = {
        snapshotId: capture.snapshotId,
        fence: after.fence,
      };
    else delete live.agentSnapshot;
    return { binding: { ...live.record }, capture };
  }

  private async captureOrEnd(live: LiveBinding) {
    try {
      return await live.driver.capture();
    } catch (error) {
      if (error instanceof ComputerAccessError && error.code === 'window-gone')
        await this.endBinding(live.record.bindingId, 'window-gone');
      throw error;
    }
  }

  async act(
    authority: ComputerAgentAuthority,
    bindingId: string,
    actions: readonly ComputerAgentAction[],
    recheck: () => Promise<boolean>,
  ): Promise<{ completed: number; outcomes: ComputerActionOutcome[] }> {
    await this.requireReady();
    const live = this.requireBinding(authority, bindingId);
    if (!live.record.rights.control)
      throw new ComputerAccessError('control-not-granted');
    const entry = this.surface(live);
    try {
      await this.requireSingleWindow(
        live.record.window.pid,
        live.record.window.windowId,
      );
    } catch (error) {
      if (error instanceof ComputerAccessError && error.code === 'window-gone')
        await this.endBinding(bindingId, 'window-gone');
      throw error;
    }
    const grant = Object.freeze({});
    this.grants.set(grant, {
      bindingId,
      sessionId: authority.sessionId,
      check: recheck,
    });
    const agent = {
      kind: 'agent' as const,
      principal: authority.principalId,
      sessionId: authority.sessionId,
    };
    const claim = await claimAgentControl(entry, agent, authority.principalId, {
      agentGrant: grant,
    });
    if (!claim.ok)
      throw new ComputerAccessError(
        claim.lease.holder?.kind === 'human'
          ? 'human-in-control'
          : 'interrupted',
      );
    const fence = claim.lease.fence;
    // Consumed by this call whatever happens: rows are only trusted from a
    // snapshot taken right before, with no control change in between (the
    // claim itself advances the fence exactly once).
    const snapshot = live.agentSnapshot;
    delete live.agentSnapshot;
    const snapshotFresh = !!snapshot && fence === snapshot.fence + 1;
    const outcomes: ComputerActionOutcome[] = [];
    const stop = (code: ComputerAccessError['code']) =>
      Object.assign(new ComputerAccessError(code), {
        completed: outcomes.length,
      });
    try {
      for (const [index, action] of actions.entries()) {
        if (action.kind === 'type' && (index > 0 || !snapshotFresh))
          throw Object.assign(
            new ComputerAccessError(
              'stale-element',
              'Typing must be the first action after computer_screenshot with includeTree. Take a new screenshot and use a row from it.',
            ),
            { completed: outcomes.length },
          );
        // Await the authority re-check FIRST; then, with no await between,
        // confirm the lease and binding and send. A person taking control
        // during the re-check stops this action.
        if (!(await recheck())) throw stop('interrupted');
        if (!entry.lease.isCurrent(fence, agent).ok)
          throw stop(
            entry.lease.snapshot().holder?.kind === 'human'
              ? 'human-in-control'
              : 'interrupted',
          );
        if (
          !this.stillLive(bindingId, live) ||
          this.options.surfaces.get(live.record.surfaceId) !== entry
        )
          throw stop('binding-ended');
        try {
          outcomes.push(
            await live.driver.act(
              action,
              action.kind === 'type' ? snapshot?.snapshotId : undefined,
            ),
          );
        } catch (error) {
          const code =
            error instanceof ComputerAccessError
              ? error.code
              : 'outcome-unknown';
          if (code === 'window-gone')
            await this.endBinding(bindingId, 'window-gone');
          throw Object.assign(
            code === 'element-not-editable'
              ? new ComputerAccessError(
                  code,
                  'Nothing was sent: that row is not a text field. Choose an editable row from the latest tree.',
                )
              : new ComputerAccessError(code),
            { completed: outcomes.length },
          );
        }
      }
      return { completed: outcomes.length, outcomes };
    } finally {
      releaseAgentControl(entry, agent, fence);
    }
  }

  async dispose() {
    await this.endEverything('restart');
  }
}
