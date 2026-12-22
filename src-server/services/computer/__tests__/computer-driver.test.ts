import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseComputerAgentAction } from '@kontourai/station-contracts/computer-access';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type ComputerHostProbeDeps,
  driverPathRefusal,
  probeComputerHost,
} from '../computer-host.js';
import { ComputerLiveSurfaceProducer } from '../computer-live-surface-producer.js';
import {
  ComputerWindowDriver,
  refusalForDriverResult,
} from '../computer-window-driver.js';
import {
  type CuaDriverRuntime,
  type CuaToolResult,
  cuaCapabilityManifest,
  cuaDriverArgs,
  cuaDriverEnvironment,
  parseCuaToolResult,
} from '../cua-driver-runtime.js';

const makeTempDir = trackTempDirs();

describe('cua capability manifests', () => {
  it('scopes a window runtime to one {pid, window_id} with no display and no raw keys', () => {
    const control = cuaCapabilityManifest({
      kind: 'window',
      pid: 42,
      windowId: 9,
      control: true,
    });
    expect(control.resources).toEqual({
      desktop: { windows: [{ pid: 42, window_id: 9 }], display: false },
    });
    const tools = (control.allow as { tools: string[] }).tools;
    expect(tools).toEqual(
      expect.arrayContaining([
        'get_window_state',
        'click',
        'scroll',
        'type_text',
      ]),
    );
    expect(tools).not.toContain('press_key');
    expect(tools).not.toContain('hotkey');
    const observe = cuaCapabilityManifest({
      kind: 'window',
      pid: 42,
      windowId: 9,
      control: false,
    });
    expect((observe.allow as { tools: string[] }).tools).toEqual([
      'start_session',
      'end_session',
      'get_window_state',
    ]);
  });

  it('gives discovery display observation but no capture or input tool', () => {
    const discovery = cuaCapabilityManifest({ kind: 'discovery' });
    expect(discovery.allow).toEqual({
      tools: ['list_windows', 'check_permissions'],
    });
    expect(discovery.resources).toEqual({ desktop: { display: true } });
  });

  it('starts bounded, with telemetry and update checks off, inheriting no secrets', () => {
    const env = cuaDriverEnvironment(
      '/home/m.json',
      {
        PATH: '/bin',
        DISPLAY: ':0',
        AWS_SECRET_ACCESS_KEY: 'x',
        GITHUB_TOKEN: 'y',
      },
      'linux',
    );
    expect(env).toMatchObject({
      PATH: '/bin',
      DISPLAY: ':0',
      CUA_DRIVER_PERMISSION_MODE: 'bounded',
      CUA_DRIVER_CAPABILITY_MANIFEST_FILE: '/home/m.json',
      CUA_DRIVER_CAPABILITY_MANIFEST_APPROVED: '1',
      CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
      CUA_DRIVER_RS_UPDATE_CHECK: 'false',
    });
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.CUA_DRIVER_EMBEDDED).toBeUndefined();
    expect(cuaDriverEnvironment('/m', {}, 'darwin').CUA_DRIVER_EMBEDDED).toBe(
      '1',
    );
  });

  it('owns a private runtime on macOS and the legacy surface everywhere', () => {
    expect(cuaDriverArgs('linux')).toEqual(['mcp', '--legacy-mcp']);
    expect(cuaDriverArgs('darwin')).toEqual(
      expect.arrayContaining(['mcp', '--legacy-mcp', '--direct', '--embedded']),
    );
  });

  it('parses results and finds a nested refusal code', () => {
    const parsed = parseCuaToolResult({
      isError: true,
      content: [{ type: 'text', text: 'refused' }],
      structuredContent: {
        refusal: { code: 'bounded_resource_outside_manifest' },
      },
    });
    expect(parsed.errorCode).toBe('bounded_resource_outside_manifest');
    const image = parseCuaToolResult({
      content: [
        {
          type: 'image',
          data: Buffer.from('a').toString('base64'),
          mimeType: 'image/png',
        },
        { type: 'image', data: 'AA==', mimeType: 'image/svg+xml' },
      ],
    });
    expect(image.images).toHaveLength(1);
    expect(image.isError).toBe(false);
  });
});

function result(partial: Partial<CuaToolResult>): CuaToolResult {
  return { isError: false, text: '', images: [], ...partial };
}

function runtime(
  answer: (tool: string, args: Record<string, unknown>) => CuaToolResult,
  log: { tool: string; args: Record<string, unknown> }[] = [],
): CuaDriverRuntime {
  return {
    closed: false,
    onClosed: () => {},
    call: async (tool, args) => {
      log.push({ tool, args });
      return answer(tool, args);
    },
    close: async () => {},
  };
}

function png(width: number, height: number) {
  const bytes = Buffer.alloc(24);
  bytes.writeUInt32BE(0x89504e47, 0);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

const capture = (structured: Record<string, unknown> = {}) =>
  result({
    structured: { pid: 5, window_id: 6, ...structured },
    images: [{ data: png(640, 384), mimeType: 'image/png' }],
  });

describe('ComputerWindowDriver', () => {
  it('maps driver refusals to actionable codes', () => {
    const code = (errorCode: string) =>
      refusalForDriverResult(result({ isError: true, errorCode }));
    expect(code('window_target_not_found')).toBe('window-gone');
    expect(code('screen_locked')).toBe('screen-locked');
    expect(code('target_focus_unconfirmed')).toBe('element-not-editable');
    expect(code('stale_element_token')).toBe('stale-element');
    expect(code('security_prompt_protected')).toBe('security-prompt-protected');
    expect(code('something_new')).toBe('driver-failed');
  });

  it('refuses locked, foreign and imageless captures', async () => {
    const locked = new ComputerWindowDriver(
      runtime(() =>
        capture({
          degraded: true,
          background_input: { exact_window: { status: 'screen_locked' } },
        }),
      ),
      5,
      6,
    );
    await expect(locked.capture()).rejects.toMatchObject({
      code: 'screen-locked',
    });
    const foreign = new ComputerWindowDriver(
      runtime(() => capture({ window_id: 99 })),
      5,
      6,
    );
    await expect(foreign.capture()).rejects.toMatchObject({
      code: 'window-gone',
    });
    const empty = new ComputerWindowDriver(
      runtime(() => result({ structured: { pid: 5, window_id: 6 } })),
      5,
      6,
    );
    await expect(empty.capture()).rejects.toMatchObject({
      code: 'driver-failed',
    });
  });

  it('always names its own window, window scope and background delivery', async () => {
    const log: { tool: string; args: Record<string, unknown> }[] = [];
    const driver = new ComputerWindowDriver(
      runtime(
        (tool) =>
          tool === 'get_window_state'
            ? capture()
            : result({ structured: { effect: 'confirmed' } }),
        log,
      ),
      5,
      6,
    );
    await expect(
      driver.act({ kind: 'click', x: 1, y: 1 }),
    ).rejects.toMatchObject({
      code: 'invalid-request',
    });
    await driver.capture();
    await expect(
      driver.act({ kind: 'click', x: 640, y: 1 }),
    ).rejects.toMatchObject({
      code: 'invalid-request',
    });
    expect(await driver.act({ kind: 'click', x: 639, y: 383 })).toEqual({
      effect: 'confirmed',
    });
    expect(log.at(-1)).toEqual({
      tool: 'click',
      args: {
        session: 'agent',
        pid: 5,
        window_id: 6,
        scope: 'window',
        delivery_mode: 'background',
        x: 639,
        y: 383,
        button: 'left',
        count: 1,
      },
    });
    expect(() =>
      driver.argsFor({ kind: 'type', element: 1, text: 'x' }),
    ).toThrow();
  });

  it('reports an action whose call failed as outcome-unknown, never success', async () => {
    const driver = new ComputerWindowDriver(
      {
        ...runtime(() => capture()),
        call: async (tool) => {
          if (tool === 'get_window_state') return capture();
          throw new Error('timeout');
        },
      },
      5,
      6,
    );
    await driver.capture();
    await expect(
      driver.act({ kind: 'click', x: 1, y: 1 }),
    ).rejects.toMatchObject({
      code: 'outcome-unknown',
    });
  });
});

describe('ComputerLiveSurfaceProducer', () => {
  it('clicks on release at the press point, cancels a held press, and takes no keyboard', async () => {
    const log: { tool: string; args: Record<string, unknown> }[] = [];
    const rt = runtime(
      (tool) =>
        tool === 'get_window_state'
          ? capture()
          : result({ structured: { effect: 'confirmed' } }),
      log,
    );
    const watcher = new ComputerWindowDriver(rt, 5, 6, 'watcher');
    await watcher.capture();
    let guarded = 0;
    const producer = new ComputerLiveSurfaceProducer(
      'computer:x',
      watcher,
      watcher,
      () => true,
      () => {},
      async () => {
        guarded += 1;
      },
    );
    expect(producer.capabilities.input).toEqual(['pointer']);
    await producer.dispatch({ kind: 'pointer', type: 'down', x: 10, y: 20 });
    await producer.dispatch({ kind: 'pointer', type: 'up', x: 300, y: 300 });
    expect(log.at(-1)?.args).toMatchObject({
      x: 10,
      y: 20,
      session: 'watcher',
    });
    expect(guarded).toBe(1);
    await producer.dispatch({ kind: 'pointer', type: 'down', x: 1, y: 1 });
    await producer.cancelHeldInput({
      buttons: ['left'],
      keys: [],
      pointer: { x: 1, y: 1 },
      pointerType: 'mouse',
      buttonPointerTypes: {},
    });
    const before = log.length;
    await producer.dispatch({ kind: 'pointer', type: 'up', x: 1, y: 1 });
    expect(log.length).toBe(before);
  });

  it('refuses input without the control right', async () => {
    const watcher = new ComputerWindowDriver(
      runtime(() => capture()),
      5,
      6,
      'watcher',
    );
    const producer = new ComputerLiveSurfaceProducer(
      'computer:x',
      watcher,
      watcher,
      () => false,
      () => {},
    );
    await expect(
      producer.dispatch({ kind: 'pointer', type: 'down', x: 1, y: 1 }),
    ).rejects.toMatchObject({ code: 'control-not-granted' });
  });
});

describe('parseComputerAgentAction', () => {
  it('accepts the three typed actions and refuses anything else whole', () => {
    expect(parseComputerAgentAction({ kind: 'click', x: 1, y: 2 })).toEqual({
      kind: 'click',
      x: 1,
      y: 2,
    });
    expect(
      parseComputerAgentAction({ kind: 'type', element: 3, text: 'hi' }),
    ).toEqual({
      kind: 'type',
      element: 3,
      text: 'hi',
    });
    for (const bad of [
      { kind: 'key', key: 'return' },
      { kind: 'click', x: -1, y: 2 },
      { kind: 'click', x: 1, y: 2, pid: 9 },
      { kind: 'type', element: 1.5, text: 'x' },
      { kind: 'type', element: 1, text: '' },
      { kind: 'scroll', x: 1, y: 1, direction: 'sideways' },
      { kind: 'shell', command: 'ls' },
    ])
      expect(parseComputerAgentAction(bad)).toBeNull();
  });
});

function probeDeps(
  partial: Partial<ComputerHostProbeDeps>,
  runs: string[][] = [],
): ComputerHostProbeDeps {
  return {
    platform: 'linux',
    env: { DISPLAY: ':0' },
    hosted: false,
    configuredDriverPath: () => null,
    uid: process.getuid?.(),
    run: async (file, args) => {
      runs.push([file, ...args]);
      return args[0] === '--version' ? 'cua-driver 0.79.3\n' : null;
    },
    ...partial,
  };
}

function driverFile(mode = 0o755) {
  const folder = join(makeTempDir('station-cua-host-'), 'bin');
  mkdirSync(folder, { mode: 0o755 });
  chmodSync(folder, 0o755);
  const file = join(folder, 'cua-driver');
  writeFileSync(file, '#!/bin/sh\n');
  chmodSync(file, mode);
  return file;
}

describe('probeComputerHost', () => {
  it.runIf(process.platform !== 'win32')(
    'is ready with a safe driver, and never executes it while off',
    async () => {
      const file = driverFile();
      const runs: string[][] = [];
      const deps = probeDeps({ configuredDriverPath: () => file }, runs);
      expect(await probeComputerHost(deps, false)).toMatchObject({
        blockers: [],
        driver: { source: 'configured', path: expect.any(String) },
      });
      expect(runs).toEqual([]);
      expect(await probeComputerHost(deps, true)).toMatchObject({
        blockers: [],
        driver: { version: '0.79.3' },
      });
    },
  );

  it.runIf(process.platform !== 'win32')(
    'refuses a driver others can write, and an old one',
    async () => {
      const writable = driverFile(0o777);
      expect(driverPathRefusal(writable, 'linux', process.getuid?.())).toBe(
        'driver-path-unsafe',
      );
      const file = driverFile();
      const old = await probeComputerHost(
        probeDeps({
          configuredDriverPath: () => file,
          run: async () => 'cua-driver 0.70.0',
        }),
      );
      expect(old.blockers).toContain('driver-version-unsupported');
    },
  );

  it('names Wayland, missing display, session 0 and hosted runtimes', async () => {
    const blockers = async (partial: Partial<ComputerHostProbeDeps>) =>
      (await probeComputerHost(probeDeps(partial))).blockers;
    expect(
      await blockers({ env: { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' } }),
    ).toContain('wayland-unsupported');
    expect(await blockers({ env: {} })).toContain('no-display');
    expect(
      await blockers({
        platform: 'win32',
        env: {},
        windowsSessionId: async () => 0,
      }),
    ).toContain('not-interactive');
    expect(
      await blockers({
        platform: 'win32',
        env: {},
        windowsSessionId: async () => null,
      }),
    ).toContain('not-interactive');
    expect(
      await blockers({
        platform: 'win32',
        env: {},
        windowsSessionId: async () => 1,
      }),
    ).not.toContain('not-interactive');
    expect(
      await blockers({ platform: 'darwin', run: async () => 'Background' }),
    ).toContain('not-interactive');
    expect(await blockers({ platform: 'freebsd' as NodeJS.Platform })).toEqual([
      'unsupported-platform',
    ]);
    expect(await blockers({ hosted: true })).toEqual(['hosted-runtime']);
    expect(await blockers({ env: { DISPLAY: ':0', PATH: '' } })).toContain(
      'driver-missing',
    );
  });

  it('refuses UNC driver paths on Windows', () => {
    expect(
      driverPathRefusal('\\\\server\\share\\cua-driver.exe', 'win32'),
    ).toBe('driver-path-unsafe');
  });
});
