import type { ComputerHostStatus } from '@kontourai/station-contracts/computer-access';
import { afterEach, describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  claimHumanControl,
  LiveSurfaceRegistry,
  releaseHumanControl,
} from '../../live-surface/registry.js';
import {
  ComputerAccessService,
  type ComputerAgentAuthority,
} from '../computer-access-service.js';
import type {
  CuaDriverRuntime,
  CuaRuntimeKind,
  CuaToolResult,
} from '../cua-driver-runtime.js';

const makeTempDir = trackTempDirs();

// A 1×1 PNG with a real IHDR (width 640, height 400 patched in below).
function png(width: number, height: number) {
  const bytes = Buffer.alloc(33);
  bytes.writeUInt32BE(0x89504e47, 0);
  bytes.writeUInt32BE(0x0d0a1a0a, 4);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

interface Call {
  runtime: number;
  tool: string;
  args: Record<string, unknown>;
}

/** A scripted Cua Driver: windows on screen, results per tool, a call log. */
class FakeDriver {
  windows = [
    { pid: 100, window_id: 7, title: 'Notes', app_name: 'Notes' },
    { pid: 200, window_id: 9, title: 'Mail', app_name: 'Mail' },
  ];
  calls: Call[] = [];
  launches: CuaRuntimeKind[] = [];
  effect = 'confirmed';
  snapshot = 's0001';
  gone = false;
  /** Runs inside the next get_window_state (to race a takeover against it). */
  duringCapture: (() => void) | null = null;
  private next = 0;

  launcher = async (
    kind: CuaRuntimeKind,
    _executable: string,
  ): Promise<CuaDriverRuntime> => {
    this.launches.push(kind);
    const id = ++this.next;
    let closed = false;
    const listeners: (() => void)[] = [];
    return {
      get closed() {
        return closed;
      },
      onClosed: (listener) => listeners.push(listener),
      call: async (tool, args) => {
        this.calls.push({ runtime: id, tool, args });
        return this.answer(kind, tool, args);
      },
      close: async () => {
        closed = true;
      },
    };
  };

  private answer(
    kind: CuaRuntimeKind,
    tool: string,
    args: Record<string, unknown>,
  ): CuaToolResult {
    const ok = (structured: Record<string, unknown>): CuaToolResult => ({
      isError: false,
      text: '',
      structured,
      images: [],
    });
    if (tool === 'list_windows') {
      // Real Cua refuses a pid filter in the discovery runtime.
      if (args.pid !== undefined)
        return {
          isError: true,
          text: 'desktop application pid is outside the capability manifest',
          errorCode: 'bounded_resource_outside_manifest',
          images: [],
        };
      return ok({ windows: this.windows });
    }
    if (tool === 'check_permissions') return ok({});
    if (kind.kind === 'window' && args.pid !== kind.pid)
      return {
        isError: true,
        text: 'outside',
        errorCode: 'bounded_resource_outside_manifest',
        images: [],
      };
    if (this.gone)
      return {
        isError: true,
        text: 'window_target_not_found',
        errorCode: 'window_target_not_found',
        images: [],
      };
    if (tool === 'get_window_state') {
      this.duringCapture?.();
      this.duringCapture = null;
      return {
        isError: false,
        text: '[0] text field "Body"',
        structured: {
          pid: args.pid,
          window_id: args.window_id,
          screenshot_width: 640,
          screenshot_height: 400,
          snapshot_id: this.snapshot,
        },
        images: [{ data: png(640, 400), mimeType: 'image/png' }],
      };
    }
    return ok({ effect: this.effect });
  }

  inputCalls() {
    return this.calls.filter((call) =>
      ['click', 'scroll', 'type_text', 'press_key'].includes(call.tool),
    );
  }
}

const OPERATOR = 'operator';
const authority: ComputerAgentAuthority = {
  principalId: OPERATOR,
  sessionId: 'session-a',
  projectId: 'project-1',
  conversationId: 'conv-a',
};
const readyHost = async (): Promise<
  Omit<ComputerHostStatus, 'permissions'>
> => ({
  platform: 'linux',
  blockers: [],
  driver: { source: 'path', path: '/usr/bin/cua-driver', version: '0.79.3' },
});

const services: ComputerAccessService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()));
});

function setup(options: { host?: typeof readyHost } = {}) {
  const driver = new FakeDriver();
  const registry = new LiveSurfaceRegistry();
  const probes: boolean[] = [];
  const service = new ComputerAccessService({
    stationHome: makeTempDir('station-computer-access-'),
    launcher: driver.launcher,
    probeHost: (runDriver) => {
      probes.push(runDriver);
      return (options.host ?? readyHost)();
    },
    surfaces: registry,
    isOperatorRequest: async (request) =>
      request.headers.get('x-test-operator') === '1',
  });
  services.push(service);
  return { driver, registry, service, probes };
}

async function approved(
  ctx: ReturnType<typeof setup>,
  control = true,
  who = authority,
) {
  await ctx.service.setEnabled(true);
  const asked = await ctx.service.request(who, { wantsControl: control });
  if (asked.state !== 'pending') throw new Error('expected pending');
  return ctx.service.approve(asked.request.requestId, {
    pid: 100,
    windowId: '7',
    control,
  });
}

const allow = async () => true;

describe('ComputerAccessService', () => {
  it('is off by default, never runs the driver while off, and refuses Agent requests', async () => {
    const ctx = setup();
    const status = await ctx.service.status();
    expect(status.enabled).toBe(false);
    expect(ctx.probes).toEqual([false]);
    await expect(
      ctx.service.request(authority, { wantsControl: true }),
    ).rejects.toMatchObject({ code: 'computer-access-disabled' });
    expect(ctx.driver.launches).toEqual([]);
  });

  it('refuses everything on a blocked host', async () => {
    const ctx = setup({
      host: async () => ({
        platform: 'linux',
        blockers: ['wayland-unsupported'],
        driver: { source: 'none' },
      }),
    });
    await ctx.service.setEnabled(true);
    await expect(
      ctx.service.request(authority, { wantsControl: false }),
    ).rejects.toMatchObject({ code: 'host-blocked' });
    await expect(ctx.service.listWindows()).rejects.toMatchObject({
      code: 'host-blocked',
    });
  });

  it('binds exactly the chosen window under a window-scoped runtime and registers its live surface', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    expect(binding.window).toMatchObject({ pid: 100, windowId: '7' });
    expect(binding.rights).toEqual({ observe: true, control: true });
    expect(ctx.driver.launches).toContainEqual({
      kind: 'window',
      pid: 100,
      windowId: 7,
      control: true,
    });
    expect(ctx.registry.get(binding.surfaceId)).toBeDefined();
    const shot = await ctx.service.screenshot(
      authority,
      binding.bindingId,
      allow,
    );
    expect(shot.capture).toMatchObject({ width: 640, height: 400 });
  });

  it('grants observe only when the Agent asked only to look, even if the operator ticks control', async () => {
    const ctx = setup();
    await ctx.service.setEnabled(true);
    const asked = await ctx.service.request(authority, { wantsControl: false });
    if (asked.state !== 'pending') throw new Error('expected pending');
    const binding = await ctx.service.approve(asked.request.requestId, {
      pid: 100,
      windowId: '7',
      control: true,
    });
    expect(binding.rights.control).toBe(false);
    expect(ctx.driver.launches).toContainEqual(
      expect.objectContaining({ kind: 'window', control: false }),
    );
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'click', x: 1, y: 1 }],
        allow,
      ),
    ).rejects.toMatchObject({ code: 'control-not-granted' });
    expect(ctx.driver.inputCalls()).toEqual([]);
  });

  it('refuses a window that is not listed now, and a process with several windows', async () => {
    const ctx = setup();
    await ctx.service.setEnabled(true);
    const asked = await ctx.service.request(authority, { wantsControl: true });
    if (asked.state !== 'pending') throw new Error('expected pending');
    await expect(
      ctx.service.approve(asked.request.requestId, {
        pid: 100,
        windowId: '8',
        control: true,
      }),
    ).rejects.toMatchObject({ code: 'window-gone' });
    ctx.driver.windows.push({
      pid: 100,
      window_id: 8,
      title: 'Second',
      app_name: 'Notes',
    });
    await expect(
      ctx.service.approve(asked.request.requestId, {
        pid: 100,
        windowId: '7',
        control: true,
      }),
    ).rejects.toMatchObject({ code: 'multi-window-process' });
    expect(ctx.driver.launches.some((kind) => kind.kind === 'window')).toBe(
      false,
    );
  });

  it('lists windows for the single-window check without a pid filter', async () => {
    const ctx = setup();
    await approved(ctx);
    const listings = ctx.driver.calls.filter((c) => c.tool === 'list_windows');
    expect(listings.length).toBeGreaterThan(0);
    expect(listings.every((c) => c.args.pid === undefined)).toBe(true);
  });

  it('refuses input once a sibling window of the process opens', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    await ctx.service.screenshot(authority, binding.bindingId, allow);
    ctx.driver.windows.push({
      pid: 100,
      window_id: 8,
      title: 'Dialog',
      app_name: 'Notes',
    });
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'click', x: 10, y: 10 }],
        allow,
      ),
    ).rejects.toMatchObject({ code: 'multi-window-process' });
    expect(ctx.driver.inputCalls()).toEqual([]);
  });

  it('gives one window to one session, even for concurrent approvals', async () => {
    const ctx = setup();
    await ctx.service.setEnabled(true);
    const other = { ...authority, sessionId: 'session-b', conversationId: 'b' };
    const a = await ctx.service.request(authority, { wantsControl: true });
    const b = await ctx.service.request(other, { wantsControl: true });
    if (a.state !== 'pending' || b.state !== 'pending') throw new Error();
    const results = await Promise.allSettled([
      ctx.service.approve(a.request.requestId, {
        pid: 100,
        windowId: '7',
        control: true,
      }),
      ctx.service.approve(b.request.requestId, {
        pid: 100,
        windowId: '7',
        control: true,
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await ctx.service.status()).bindings).toHaveLength(1);
  });

  it('stops an action when a person takes control during the authority re-check', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    await ctx.service.screenshot(authority, binding.bindingId, allow);
    const entry = ctx.registry.get(binding.surfaceId)!;
    // The first re-check authorizes the claim; the person takes control
    // during the second, the one awaited right before the first send.
    let rechecks = 0;
    const recheck = async () => {
      rechecks += 1;
      if (rechecks === 2)
        claimHumanControl(entry, { kind: 'human', principal: OPERATOR });
      return true;
    };
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'click', x: 10, y: 10 }],
        recheck,
      ),
    ).rejects.toMatchObject({ code: 'human-in-control', completed: 0 });
    expect(rechecks).toBe(2);
    expect(ctx.driver.inputCalls()).toEqual([]);
  });

  it('refuses the claim itself when a person takes control while it is authorized', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    const entry = ctx.registry.get(binding.surfaceId)!;
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'click', x: 10, y: 10 }],
        async () => {
          claimHumanControl(entry, { kind: 'human', principal: OPERATOR });
          return true;
        },
      ),
    ).rejects.toMatchObject({ code: 'human-in-control' });
    expect(ctx.driver.inputCalls()).toEqual([]);
  });

  it('refuses Agent input and screenshots while a person holds control', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    const entry = ctx.registry.get(binding.surfaceId)!;
    claimHumanControl(entry, { kind: 'human', principal: OPERATOR });
    await expect(
      ctx.service.screenshot(authority, binding.bindingId, allow),
    ).rejects.toMatchObject({ code: 'human-in-control' });
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'click', x: 10, y: 10 }],
        allow,
      ),
    ).rejects.toMatchObject({ code: 'human-in-control' });
    expect(ctx.driver.inputCalls()).toEqual([]);
  });

  it('drops a screenshot when a person takes and releases control while it is captured', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    const entry = ctx.registry.get(binding.surfaceId)!;
    const human = { kind: 'human' as const, principal: OPERATOR };
    ctx.driver.duringCapture = () => {
      const claim = claimHumanControl(entry, human);
      if (claim.ok) releaseHumanControl(entry, human, claim.lease.epoch);
    };
    await expect(
      ctx.service.screenshot(authority, binding.bindingId, allow),
    ).rejects.toMatchObject({ code: 'interrupted' });
  });

  it('types only into a row of the Agent’s fresh snapshot, as the first action', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'type', element: 0, text: 'hi' }],
        allow,
      ),
    ).rejects.toMatchObject({ code: 'stale-element' });
    await ctx.service.screenshot(authority, binding.bindingId, allow);
    await ctx.service.act(
      authority,
      binding.bindingId,
      [{ kind: 'type', element: 0, text: 'hi' }],
      allow,
    );
    const typed = ctx.driver.inputCalls().at(-1)!;
    expect(typed.tool).toBe('type_text');
    expect(typed.args).toMatchObject({
      session: 'agent',
      pid: 100,
      window_id: 7,
      scope: 'window',
      delivery_mode: 'background',
      element_token: 's0001:0',
      text: 'hi',
    });
    // The snapshot is consumed: typing again needs a new screenshot.
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'type', element: 0, text: 'again' }],
        allow,
      ),
    ).rejects.toMatchObject({ code: 'stale-element' });
    await ctx.service.screenshot(authority, binding.bindingId, allow);
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [
          { kind: 'click', x: 5, y: 5 },
          { kind: 'type', element: 0, text: 'late' },
        ],
        allow,
      ),
    ).rejects.toMatchObject({ code: 'stale-element', completed: 1 });
    expect(ctx.driver.calls.some((c) => c.tool === 'press_key')).toBe(false);
  });

  it('refuses a snapshot taken before a person took control', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    await ctx.service.screenshot(authority, binding.bindingId, allow);
    const entry = ctx.registry.get(binding.surfaceId)!;
    const human = { kind: 'human' as const, principal: OPERATOR };
    const claim = claimHumanControl(entry, human);
    if (claim.ok) releaseHumanControl(entry, human, claim.lease.epoch);
    await expect(
      ctx.service.act(
        authority,
        binding.bindingId,
        [{ kind: 'type', element: 0, text: 'hi' }],
        allow,
      ),
    ).rejects.toMatchObject({ code: 'stale-element' });
    expect(ctx.driver.inputCalls()).toEqual([]);
  });

  it('keeps live-view captures in a separate driver session from the Agent', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    await ctx.service.screenshot(authority, binding.bindingId, allow);
    const captures = ctx.driver.calls.filter(
      (c) => c.tool === 'get_window_state',
    );
    expect(captures.every((c) => c.args.session === 'agent')).toBe(true);
    const entry = ctx.registry.get(binding.surfaceId)!;
    const frames: number[] = [];
    await entry.producer.start(
      { maxFps: 2, quality: 80, maxWidth: 1280, maxHeight: 800 },
      (header) => {
        frames.push(header.seq);
        entry.producer.ack(header.seq);
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    await entry.producer.stop();
    expect(frames.length).toBeGreaterThan(0);
    expect(
      ctx.driver.calls
        .filter((c) => c.tool === 'get_window_state')
        .some((c) => c.args.session === 'watcher'),
    ).toBe(true);
  });

  it('never lets another session, conversation or principal use a binding', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    for (const stranger of [
      { ...authority, sessionId: 'session-z' },
      { ...authority, conversationId: 'conv-z' },
      { ...authority, principalId: 'someone-else' },
    ]) {
      await expect(
        ctx.service.screenshot(stranger, binding.bindingId, allow),
      ).rejects.toMatchObject({ code: 'not-approved' });
      expect(ctx.service.agentStatus(stranger).binding).toBeUndefined();
    }
  });

  it('ends the binding when the window goes away', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    ctx.driver.gone = true;
    await expect(
      ctx.service.screenshot(authority, binding.bindingId, allow),
    ).rejects.toMatchObject({ code: 'window-gone' });
    expect(ctx.registry.get(binding.surfaceId)).toBeUndefined();
    await expect(
      ctx.service.screenshot(authority, binding.bindingId, allow),
    ).rejects.toMatchObject({ code: 'window-gone' });
    expect(ctx.service.agentStatus(authority).lastEnded?.endReason).toBe(
      'window-gone',
    );
  });

  it('turning Computer access off ends every binding and its surface', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    await ctx.service.setEnabled(false);
    expect(ctx.registry.get(binding.surfaceId)).toBeUndefined();
    await expect(
      ctx.service.screenshot(authority, binding.bindingId, allow),
    ).rejects.toMatchObject({ code: 'computer-access-disabled' });
  });

  it('admits only the operator in person to the live surface', async () => {
    const ctx = setup();
    const binding = await approved(ctx);
    const entry = ctx.registry.get(binding.surfaceId)!;
    const operator = new Request('http://station/x', {
      headers: { 'x-test-operator': '1' },
    });
    const other = new Request('http://station/x');
    expect(await entry.authorize(OPERATOR, 'view', { request: operator })).toBe(
      true,
    );
    expect(await entry.authorize(OPERATOR, 'view', { request: other })).toBe(
      false,
    );
    expect(await entry.authorize(OPERATOR, 'view')).toBe(false);
    // An agent grant Station did not mint is refused.
    expect(await entry.authorize(OPERATOR, 'input', { agentGrant: {} })).toBe(
      false,
    );
  });

  it('expires a binding after its lifetime', async () => {
    let now = 1_000_000;
    const driver = new FakeDriver();
    const service = new ComputerAccessService({
      stationHome: makeTempDir('station-computer-access-'),
      launcher: driver.launcher,
      probeHost: readyHost,
      surfaces: new LiveSurfaceRegistry(),
      isOperatorRequest: async () => false,
      now: () => now,
    });
    services.push(service);
    await service.setEnabled(true);
    const asked = await service.request(authority, { wantsControl: true });
    if (asked.state !== 'pending') throw new Error();
    const binding = await service.approve(asked.request.requestId, {
      pid: 100,
      windowId: '7',
      control: true,
    });
    now += 61 * 60 * 1000;
    await expect(
      service.screenshot(authority, binding.bindingId, allow),
    ).rejects.toMatchObject({ code: 'binding-ended' });
  });
});
