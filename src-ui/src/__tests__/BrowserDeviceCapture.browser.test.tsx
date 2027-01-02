/** @vitest-environment node */
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  encodeLiveSurfaceRecord,
  LIVE_SURFACE_FRAMES_CONTENT_TYPE,
  type LiveSurfaceControlLease,
  type LiveSurfaceInput,
  type LiveSurfaceInputResult,
  type LiveSurfaceLeaseResult,
  type LiveSurfaceRecord,
  parseLiveSurfaceInputBatch,
  parseLiveSurfaceLeaseRequest,
} from '@kontourai/station-contracts/live-surface';
import type {
  DeviceHostSummary,
  MobileDeviceCapture,
  MobileDeviceInventory,
  MobileDeviceSession,
} from '@kontourai/station-contracts/mobile-device';
import type {
  ProjectConfig,
  ProjectMetadata,
} from '@kontourai/station-contracts/project';
import type {
  BrowserConsoleView,
  BrowserNavigationView,
  BrowserPaneAccessView,
  BrowserSessionView,
} from '@kontourai/station-contracts/workspace-browser-pane';
import {
  type Browser,
  type BrowserContext,
  type ConsoleMessage,
  chromium,
  type Locator,
  type Page,
} from '@playwright/test';
import { build, loadConfigFromFile } from 'vite';
import { expect, test } from 'vitest';
import { UI_MIME_TYPES } from '../../../packages/cli/src/commands/lifecycle';
import { execFileSyncBounded } from '../../../scripts/lib/bounded-capture.mjs';
import { trackTempDirs } from '../../../src-server/__test-utils__/temp-dirs';

const ROOT = resolve(import.meta.dirname, '../../..');
const DRIVER = 'src-ui/src/__tests__/BrowserDeviceCapture.browser.test.tsx';
const FIXTURE = 'src-ui/src/__tests__/fixtures/browser-device-capture.ts';
const RESOURCE = 'scripts/vitest-resource-manifest.mjs';
const BROWSER_ID = 'bs_11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const BROWSER_SURFACE = 'browser:11111111-1111-4111-8111-111111111111:g1';
const DEVICE_SURFACE = `device:android:${DEVICE_ID}`;
const STAMP = '2026-11-04T12:00:00.000Z';
const DEVICE_ROOT = '/api/mobile-devices/hosts/local';
const TARGET_ROOT = `${DEVICE_ROOT}/devices/android/emulator-5584`;
const BROWSER_ROOT = `/api/browser/sessions/${BROWSER_ID}`;
const ACTION_MS = 8_000;
const makeTempDir = trackTempDirs({ lifetime: 'file' });

// The declared a9 integration inputs, not an entire repository source scan.
const DECLARED_PRODUCT_PATHS = [
  '.changeset/browser-device-agent-activity.md',
  'docs/architecture/module-map.md',
  'docs/guides/browser-workspace.md',
  'docs/guides/keyboard-shortcuts.md',
  'docs/guides/mobile-device-workspace.md',
  'docs/guides/walkthroughs.md',
  'docs/learn/review-ledger/notes/20261104T060351.729Z-8c2a42d270e8.json',
  'docs/learn/review-ledger/notes/20261104T103019.010Z-c4802d6a189c.json',
  'docs/learn/review-ledger/records/docs/architecture/module-map.md.json',
  'docs/learn/review-ledger/records/docs/guides/browser-workspace.md.json',
  'docs/learn/review-ledger/records/docs/guides/keyboard-shortcuts.md.json',
  'docs/learn/review-ledger/records/docs/guides/mobile-device-workspace.md.json',
  'docs/reference/browser-and-devices.md',
  'packages/contracts/src/__tests__/live-surface.test.ts',
  'packages/contracts/src/live-surface.ts',
  'scripts/run-test-mutations.mjs',
  'src-server/routes/__tests__/device-agent.routes.test.ts',
  'src-server/routes/__tests__/live-surface.routes.test.ts',
  'src-server/routes/live-surface.ts',
  'src-server/runtime/routes/runtime-routes.ts',
  'src-server/services/devices/__tests__/device-live-surface-producer.test.ts',
  'src-server/services/devices/device-automation.ts',
  'src-server/services/devices/device-live-surface-producer.ts',
  'src-server/services/live-surface/__tests__/surface-hub.test.ts',
  'src-server/services/live-surface/producer.ts',
  'src-server/services/live-surface/surface-hub.ts',
  'src-server/tools/station-docs-content.ts',
  'src-ui/src/__tests__/useChatInput.browserIntake.test.tsx',
  'src-ui/src/contexts/KeyboardShortcutsContext.tsx',
  'src-ui/src/contexts/chat-drafts-store.ts',
  'src-ui/src/hooks/useChatInput.ts',
  'src-ui/src/hooks/useComposerAttachments.ts',
  'src-ui/src/lib/__tests__/conversation-file-intake.test.ts',
  'src-ui/src/lib/conversation-file-intake.ts',
  'src-ui/src/live-surface/LiveSurfaceCanvas.css',
  'src-ui/src/live-surface/LiveSurfaceCanvas.tsx',
  'src-ui/src/live-surface/__tests__/LiveSurfaceCanvas.test.tsx',
  'src-ui/src/live-surface/__tests__/useLiveSurface.test.tsx',
  'src-ui/src/live-surface/useLiveSurface.ts',
  'src-ui/src/views/settings/BrowserLocalTargetsPanel.tsx',
  'src-ui/src/views/settings/__tests__/BrowserDevicesSection.test.tsx',
  'src-ui/src/workspace-panes/DeviceWorkspacePane.tsx',
  'src-ui/src/workspace-panes/PaneOverflowMenu.css',
  'src-ui/src/workspace-panes/PaneOverflowMenu.tsx',
  'src-ui/src/workspace-panes/__tests__/DeviceWorkspacePane.hosts.test.tsx',
  'src-ui/src/workspace-panes/__tests__/DeviceWorkspacePane.live.test.tsx',
  'src-ui/src/workspace-panes/__tests__/DeviceWorkspacePane.picker.test.tsx',
  'src-ui/src/workspace-panes/__tests__/deviceWorkspacePaneHarness.tsx',
  'src-ui/src/workspace-panes/browser-pane/BrowserPane.tsx',
  'src-ui/src/workspace-panes/browser-pane/BrowserScreenshot.tsx',
  'src-ui/src/workspace-panes/browser-pane/BrowserSessionList.tsx',
  'src-ui/src/workspace-panes/browser-pane/__tests__/BrowserPane.pageTools.test.tsx',
  'src-ui/src/workspace-panes/browser-pane/__tests__/BrowserPane.test.tsx',
  'src-ui/src/workspace-panes/browser-pane/useBrowserArtifactIntake.ts',
  'src-ui/src/workspace-panes/device/DeviceToolsDrawer.tsx',
  'src-ui/src/workspace-panes/deviceOutcome.ts',
  'tests/device-pane.spec.ts',
] as const;

function sha256(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function git(...args: string[]) {
  return execFileSyncBounded('git', args, {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true,
  }).trimEnd();
}

function identity() {
  const dirty = git('status', '--porcelain=v1', '--untracked-files=all');
  for (const line of dirty.split('\n').filter(Boolean)) {
    if (![DRIVER, FIXTURE, RESOURCE].includes(line.slice(3)))
      throw new Error(`Unexpected dirty build input: ${line}`);
  }
  if (git('diff', '--cached', '--name-only'))
    throw new Error('Expected an empty index for the frozen render candidate');
  const sources = DECLARED_PRODUCT_PATHS.map((file) => ({
    path: file,
    sha256: sha256(readFileSync(join(ROOT, file))),
  }));
  const config = [
    RESOURCE,
    'vite.config.ts',
    'vitest.config.ts',
    'package.json',
    'pnpm-lock.yaml',
  ].map((file) => ({
    path: file,
    sha256: sha256(readFileSync(join(ROOT, file))),
  }));
  return {
    head: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    dirty,
    product: sha256(JSON.stringify(sources)),
    sources,
    driver: sha256(readFileSync(join(ROOT, DRIVER))),
    fixture: sha256(readFileSync(join(ROOT, FIXTURE))),
    config,
    node: process.version,
  };
}

// A real PNG with explicit encoded dimensions. Colored blocks identify supplied
// fixture pixels; they are not a screenshot of an emulator or remote browser.
function fixturePng(width: number, height: number) {
  function chunk(name: string, bytes: Buffer) {
    const data = Buffer.concat([Buffer.from(name), bytes]);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const size = Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, data, checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((1 + width * 3) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * (1 + width * 3) + 1 + x * 3;
      rows[at] = y < height / 5 ? 50 : 24;
      rows[at + 1] = x < width / 2 ? 74 : 120;
      rows[at + 2] = y < height / 5 ? 130 : 95;
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const project: ProjectMetadata = {
  id: 'p-alpha',
  slug: 'alpha',
  name: 'Alpha',
  hasWorkingDirectory: false,
  layoutCount: 0,
  hasKnowledge: false,
};
const projectConfig: ProjectConfig = {
  id: project.id,
  slug: project.slug,
  name: project.name,
  createdAt: STAMP,
  updatedAt: STAMP,
};
const device: MobileDeviceInventory = {
  hostId: 'local',
  state: 'ready',
  observedAt: STAMP,
  canManageDevices: true,
  devices: [
    {
      hostId: 'local',
      platform: 'android',
      deviceId: 'emulator-5584',
      name: 'Pixel 10 Pro XL',
      runtime: 'Android 16',
      booted: true,
    },
  ],
};
const session: MobileDeviceSession = {
  sessionId: DEVICE_ID,
  surfaceId: DEVICE_SURFACE,
  hostId: 'local',
  platform: 'android',
  deviceId: 'emulator-5584',
  name: 'Pixel 10 Pro XL',
  runtime: 'Android 16',
  openedAt: STAMP,
};
const browserSession: BrowserSessionView = {
  browserSessionId: BROWSER_ID,
  projectId: project.id,
  projectSlug: project.slug,
  principalKey: 'operator',
  reach: 'operator',
  url: 'https://example.test/controlled-capture',
  title: 'Controlled capture',
  viewport: { width: 800, height: 600, deviceScaleFactor: 1 },
  generation: 1,
  state: 'live',
  createdAt: STAMP,
  updatedAt: STAMP,
  history: {
    entries: [
      {
        seq: 2,
        at: STAMP,
        kind: 'page-navigated',
        actor: { kind: 'system' },
        count: 3,
      },
    ],
    total: 7,
    omittedFromSummary: 1,
  },
  activity: { agentDriven: false },
  surfaceId: BROWSER_SURFACE,
};

function json<T>(response: ServerResponse, data: T) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ success: true, data }));
}

function refuse(response: ServerResponse) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(403, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ success: false, code: 'access-denied' }));
}

type RecordEvidence = (kind: string, value: unknown) => void;

async function settle(root: Locator, label: string, record: RecordEvidence) {
  const result = await root.evaluate(async (element) => {
    const focus = document.activeElement;
    const frames: number[] = [];
    let repeatedTimestamps = 0;
    let deadline: number | undefined;
    const relevant = () =>
      document.getAnimations().filter((animation) => {
        const effect = animation.effect;
        const target = effect instanceof KeyframeEffect ? effect.target : null;
        return (
          target instanceof Element &&
          (element.contains(target) || target.contains(element))
        );
      });
    const active = () => {
      if (
        !element.isConnected ||
        !focus?.isConnected ||
        document.activeElement !== focus ||
        document.visibilityState !== 'visible' ||
        !document.hasFocus() ||
        element.getClientRects().length === 0 ||
        getComputedStyle(element).visibility !== 'visible'
      )
        throw new Error('Settlement root, document, or held focus changed');
    };
    const finite = (animations: Animation[]) => {
      if (
        animations.some(
          (animation) =>
            animation.playState === 'paused' ||
            !Number.isFinite(animation.playbackRate) ||
            animation.playbackRate <= 0 ||
            !Number.isFinite(animation.effect?.getComputedTiming().endTime),
        )
      )
        throw new Error('Paused or nonfinite native animation');
    };
    const describe = (animations: Animation[]) =>
      animations.map((animation) => ({
        state: animation.playState,
        pending: animation.pending,
        playbackRate: animation.playbackRate,
        endTime: animation.effect?.getComputedTiming().endTime,
      }));
    let initial: Animation[] = [];
    try {
      if (!focus) throw new Error('Settlement has no captured focused element');
      active();
      initial = relevant();
      finite(initial);
      await Promise.race([
        (async () => {
          await document.fonts.ready;
          await Promise.all(initial.map((animation) => animation.ready));
          active();
          finite(initial);
          await Promise.all(initial.map((animation) => animation.finished));
          // Chromium can deliver successive callbacks for the same frame time.
          while (deadline !== undefined && frames.length < 2) {
            const time = await new Promise<number>((resolveFrame) =>
              window.requestAnimationFrame(resolveFrame),
            );
            active();
            if (time === frames[0]) repeatedTimestamps += 1;
            else frames.push(time);
          }
        })(),
        new Promise<never>((_, reject) => {
          deadline = window.setTimeout(
            () => reject(new Error('Native animation/font/RAF deadline')),
            3_000,
          );
        }),
      ]);
      active();
      const after = relevant();
      finite(after);
      if (frames.length !== 2 || !(frames[1]! > frames[0]!))
        throw new Error('Native RAF timestamps did not advance');
      if (
        after.some(
          (animation) =>
            !initial.includes(animation) ||
            animation.pending ||
            animation.playState === 'running',
        )
      )
        throw new Error('Native animation set changed during settlement');
      return {
        ok: true,
        frames,
        repeatedTimestamps,
        animations: describe(initial),
        focus: focus.tagName,
      };
    } catch (error) {
      return {
        ok: false,
        frames,
        repeatedTimestamps,
        animations: describe(initial),
        error: error instanceof Error ? error.message : String(error),
        connected: element.isConnected,
        focusConnected: focus?.isConnected,
        sameFocus: document.activeElement === focus,
        visibility: document.visibilityState,
        documentFocused: document.hasFocus(),
      };
    } finally {
      window.clearTimeout(deadline);
      deadline = undefined;
    }
  });
  record('settlement', { label, ...result });
  if (!result.ok)
    throw new Error(
      `Settlement failed (${label}): ${result.error} (frames: ${result.frames.join(', ')}, repeated: ${result.repeatedTimestamps})`,
    );
}

async function focused(locator: Locator) {
  return locator.evaluate((element) => element === document.activeElement);
}

async function tabTo(page: Page, locator: Locator) {
  await locator.waitFor({ state: 'visible' });
  for (let step = 0; step < 80; step += 1) {
    if (await focused(locator)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(
    `Ordinary Tab did not reach ${await locator.getAttribute('aria-label')}`,
  );
}

async function keyTo(page: Page, locator: Locator, key: string) {
  for (let step = 0; step < 20; step += 1) {
    if (await focused(locator)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`Ordinary ${key} did not reach the requested control`);
}

async function geometry(
  locator: Locator,
  page: Page,
  label: string,
  record: RecordEvidence,
) {
  const measure = () =>
    locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      const style = getComputedStyle(element);
      const pane = element.closest('.browser-pane, .device-pane, .pane-menu');
      return {
        rect: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          right: rect.right,
          bottom: rect.bottom,
        },
        viewport: { width: innerWidth, height: innerHeight },
        scroll: { x: scrollX, y: scrollY },
        connected: element.isConnected,
        active: document.activeElement === element,
        focusVisible: element.matches(':focus-visible'),
        focus: {
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
          outlineOffset: style.outlineOffset,
          boxShadow: style.boxShadow,
        },
        overflow: {
          document: {
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          },
          element: {
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
            x: style.overflowX,
            y: style.overflowY,
          },
          pane: pane
            ? {
                scrollWidth: pane.scrollWidth,
                clientWidth: pane.clientWidth,
                scrollHeight: pane.scrollHeight,
                clientHeight: pane.clientHeight,
              }
            : null,
        },
        hit: !!hit && element.contains(hit),
        hitIdentity: hit
          ? {
              tag: hit.tagName,
              role: hit.getAttribute('role'),
              label: hit.getAttribute('aria-label'),
            }
          : null,
      };
    });
  // Keep even the pre-settlement measurement if animation/focus settlement fails.
  record('geometry-before-settlement', { label, ...(await measure()) });
  await settle(locator, label, record);
  const raw = await measure();
  record('geometry', { label, ...raw });
  const minimum = page.viewportSize()!.width === 390 ? 44 : 0;
  expect(raw.connected).toBe(true);
  if (minimum) {
    expect(raw.rect.width).toBeGreaterThanOrEqual(minimum);
    expect(raw.rect.height).toBeGreaterThanOrEqual(minimum);
  } else {
    expect(raw.rect.width).toBeGreaterThan(0);
    expect(raw.rect.height).toBeGreaterThan(0);
  }
  expect(raw.rect.x).toBeGreaterThanOrEqual(0);
  expect(raw.rect.y).toBeGreaterThanOrEqual(0);
  expect(raw.rect.right).toBeLessThanOrEqual(raw.viewport.width + 1);
  expect(raw.rect.bottom).toBeLessThanOrEqual(raw.viewport.height + 1);
  expect(raw.hit).toBe(true);
}

async function productionAssets(
  temporary: string,
  output: string,
  record: RecordEvidence,
) {
  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(ROOT, 'vite.config.ts'),
    ROOT,
  );
  if (!loaded) throw new Error('Production Vite configuration unavailable');
  for (const file of loaded.dependencies) {
    record('build-config-input', {
      path: relative(ROOT, file).replaceAll('\\', '/'),
      sha256: sha256(readFileSync(file)),
    });
  }
  const result = await build({
    ...loaded.config,
    configFile: false,
    mode: 'production',
    root: join(ROOT, 'src-ui'),
    publicDir: join(ROOT, 'src-ui/public'),
    cacheDir: join(temporary, 'vite-cache'),
    plugins: [
      ...(loaded.config.plugins ?? []),
      {
        name: 'browser-device-build-input-receipt',
        generateBundle() {
          for (const id of this.getModuleIds()) {
            const file = id.split('?')[0]!;
            if (
              !isAbsolute(file) ||
              !existsSync(file) ||
              !statSync(file).isFile()
            )
              continue;
            const bytes = readFileSync(file);
            record('build-input', {
              path: relative(ROOT, file).replaceAll('\\', '/'),
              sha256: sha256(bytes),
              bytes: bytes.byteLength,
            });
          }
        },
      },
    ],
    build: {
      ...loaded.config.build,
      write: false,
      outDir: join(temporary, 'production-output'),
      rollupOptions: {
        ...loaded.config.build?.rollupOptions,
        input: join(ROOT, FIXTURE),
      },
    },
  });
  if (Array.isArray(result) || !('output' in result))
    throw new Error('Expected a single production fixture bundle');
  const files = new Map<string, Buffer>();
  const styles = new Set<string>();
  let entry: string | undefined;
  for (const item of result.output) {
    const source = item.type === 'chunk' ? item.code : item.source;
    const bytes =
      typeof source === 'string'
        ? Buffer.from(source, 'utf8')
        : Buffer.from(source);
    const bundleRoot = resolve(output, 'bundle');
    const retained = resolve(bundleRoot, item.fileName);
    const boundary = relative(bundleRoot, retained);
    if (boundary.startsWith('..') || isAbsolute(boundary))
      throw new Error('Emitted asset escaped owned artifact directory');
    mkdirSync(dirname(retained), { recursive: true });
    writeFileSync(retained, bytes);
    files.set('/' + item.fileName, bytes);
    record('emitted-asset', {
      path: item.fileName,
      retained,
      sha256: sha256(bytes),
      bytes: bytes.byteLength,
    });
    if (item.type === 'chunk' && item.isEntry) {
      if (entry) throw new Error('Multiple production fixture entry chunks');
      entry = item.fileName;
      for (const css of item.viteMetadata?.importedCss ?? []) styles.add(css);
    }
  }
  if (!entry || !styles.size)
    throw new Error('Missing emitted production entry or CSS');
  for (const css of styles) {
    if (!files.has('/' + css)) throw new Error(`Missing emitted CSS: ${css}`);
  }
  const html =
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.png">' +
    [...styles]
      .map((css) => `<link rel="stylesheet" href="/${css}">`)
      .join('') +
    '</head><body style="margin:0"><div id="root"></div><script type="module" src="/' +
    entry +
    '"></script></body></html>';
  record('production-html', {
    sha256: sha256(html),
    entry,
    styles: [...styles],
  });
  writeFileSync(join(output, 'fixture.html'), html);
  return { files, html, publicRoot: realpathSync(join(ROOT, 'src-ui/public')) };
}

test('Capture and Retry: widths and themes', async () => {
  // All owned lifetimes start here, never when Vitest collects this module.
  const binding = identity();
  const key = sha256(JSON.stringify(binding)).slice(0, 16);
  const runId = `${key}-${randomUUID()}`;
  const output = join(
    ROOT,
    '.kontourai/veritas/evidence/browser-device-capture',
    runId,
  );
  mkdirSync(output, { recursive: true });
  const temporary = realpathSync(
    makeTempDir('station-browser-device-capture-'),
  );
  const errors: string[] = [];
  const unexpected: string[] = [];
  const requests: string[] = [];
  const captures: Array<{
    path: string;
    sha256: string;
    bytes: number;
    background: string;
    focus: string | null;
  }> = [];
  const sockets = new Set<Socket>();
  const streams = new Map<ServerResponse, ReturnType<typeof setInterval>>();
  const held = new Set<ServerResponse>();
  const ownedContexts = new Set<BrowserContext>();
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let detachFocusObservation: (() => void) | undefined;
  let assets: Awaited<ReturnType<typeof productionAssets>> | undefined;
  const evidence: Array<{ kind: string; value: unknown }> = [];
  const record: RecordEvidence = (kind, value) => {
    evidence.push({ kind, value });
    appendFileSync(
      join(output, 'observations.jsonl'),
      JSON.stringify({ kind, value }) + '\n',
    );
  };
  const packets: Array<{
    sequence: number;
    context: string;
    phase: string;
    method: string;
    path: string;
    body: string;
    status?: number;
    reply?: LiveSurfaceInputResult | LiveSurfaceLeaseResult;
  }> = [];
  const leases = new Map<string, LiveSurfaceControlLease>();
  const emitters = new Map<ServerResponse, () => void>();
  const leaseFor = (surfaceId: string): LiveSurfaceControlLease => {
    const current = leases.get(surfaceId);
    if (
      current?.holder &&
      current.expiresAt !== null &&
      current.expiresAt <= Date.now()
    ) {
      const expired = {
        ...current,
        holder: null,
        expiresAt: null,
        fence: (current.fence ?? 0) + 1,
      };
      leases.set(surfaceId, expired);
      return expired;
    }
    return (
      current ?? {
        surfaceId,
        epoch: 0,
        holder: null,
        expiresAt: null,
        fence: 0,
      }
    );
  };
  let phase = 'initial';
  let positiveIndex = 0;
  let inputSource: string | undefined;
  const positiveEvents: LiveSurfaceInput[] = [
    { kind: 'key', type: 'down', key: 'ArrowLeft', code: 'ArrowLeft' },
    { kind: 'key', type: 'up', key: 'ArrowLeft', code: 'ArrowLeft' },
  ];
  const heldBrowser = new Set<ServerResponse>();
  let holdBrowserScreenshot = false;
  const cleanupErrors: Array<{ label: string; error: unknown }> = [];
  let caught = false;
  let traceActive = false;
  let contextLabel = 'not-created';
  const clean = async (
    label: string,
    action: () => unknown | Promise<unknown>,
  ) => {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.resolve().then(action),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () => reject(new Error('Owned cleanup deadline')),
            ACTION_MS,
          );
        }),
      ]);
    } catch (error) {
      cleanupErrors.push({ label, error });
    } finally {
      clearTimeout(deadline);
    }
  };
  const closeContext = async () => {
    for (const response of [...held, ...heldBrowser]) {
      await clean('held response403', () => refuse(response));
    }
    await clean('provider unmount', async () => {
      if (page && !page.isClosed())
        await page.evaluate(() =>
          window.dispatchEvent(new Event('browser-device-fixture-dispose')),
        );
    });
    await clean('passive focus observation', () => {
      detachFocusObservation?.();
      detachFocusObservation = undefined;
    });
    if (context && traceActive) {
      await clean('context trace', async () => {
        const path = join(output, `${contextLabel}.trace.zip`);
        await context!.tracing.stop({ path });
        traceActive = false;
        const bytes = readFileSync(path);
        record('trace', {
          label: contextLabel,
          path,
          sha256: sha256(bytes),
          bytes: bytes.byteLength,
        });
      });
    }
    await clean('context close', () => context?.close());
    context = undefined;
    page = undefined;
    traceActive = false;
  };
  const readBody = async (request: IncomingMessage) => {
    const parts: Buffer[] = [];
    let total = 0;
    for await (const chunk of request) {
      const bytes = Buffer.from(chunk);
      total += bytes.byteLength;
      if (total > 16 * 1024) throw new Error('Fixture body exceeded16KiB');
      parts.push(bytes);
    }
    return Buffer.concat(parts).toString('utf8');
  };
  let browserVersion: string | undefined;
  let failure: unknown;
  let captureCount = 0;
  let screenshotCount = 0;
  let downloads = 0;
  let comprehensive = false;
  let opened = false;
  const reached: string[] = [];
  const planned: string[] = [];
  const browserPng = fixturePng(800, 600);
  const devicePng = fixturePng(390, 844);
  const capture: MobileDeviceCapture = {
    captureId: 'controlled-capture',
    target: {
      hostId: 'local',
      platform: 'android',
      deviceId: 'emulator-5584',
    },
    capturedAt: STAMP,
    mimeType: 'image/png',
    width: 390,
    height: 844,
    pngBase64: devicePng.toString('base64'),
  };

  function sendStream(response: ServerResponse, surfaceId: string) {
    response.writeHead(200, {
      'content-type': LIVE_SURFACE_FRAMES_CONTENT_TYPE,
      'cache-control': 'no-store',
    });
    const state: LiveSurfaceRecord = {
      kind: 'state',
      state: {
        surfaceId,
        lease: leaseFor(surfaceId),
        effectiveParams: {
          maxFps: 15,
          quality: 70,
          maxWidth: 1600,
          maxHeight: 1600,
        },
        viewer: { principal: 'operator', device: 'controlled-browser' },
        wedged: false,
        wedgedSince: null,
        inputChannel: 'connected',
        videoMode: 'live',
        orientation: 'portrait',
        hostId: 'local',
      },
    };
    let sequence = 0;
    const emit = () => {
      sequence += 1;
      const isDevice = surfaceId === DEVICE_SURFACE;
      const lease = leaseFor(surfaceId);
      state.state.lease = lease;
      const frame: LiveSurfaceRecord = {
        kind: 'frame',
        header: {
          surfaceId,
          seq: sequence,
          epoch: lease.epoch,
          codec: 'png',
          width: isDevice ? 390 : 800,
          height: isDevice ? 844 : 600,
          deviceScaleFactor: 1,
          capturedAt: Date.parse(STAMP) + sequence,
        },
        body: isDevice ? devicePng : browserPng,
      };
      response.write(encodeLiveSurfaceRecord(state));
      response.write(encodeLiveSurfaceRecord(frame));
    };
    emit();
    const timer = setInterval(emit, 1_000);
    streams.set(response, timer);
    emitters.set(response, emit);
    response.once('close', () => {
      clearInterval(timer);
      streams.delete(response);
      emitters.delete(response);
    });
  }

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      const method = request.method ?? 'GET';
      if (path.startsWith('/api/')) {
        const route = `${method} ${path}${url.search}`;
        requests.push(route);
        const rawBody =
          method === 'POST' || method === 'PUT' || method === 'DELETE'
            ? await readBody(request)
            : '';
        const inputMatch =
          /^\/api\/live-surfaces\/([^/]+)\/(input|lease)$/.exec(path);
        if (inputMatch) {
          const surfaceId = decodeURIComponent(inputMatch[1]!);
          const packet: (typeof packets)[number] = {
            sequence: packets.length + 1,
            context: contextLabel,
            phase,
            method,
            path: path + url.search,
            body: rawBody,
          };
          packets.push(packet);
          record('packet-received', { ...packet });
          if (method !== 'POST' || surfaceId !== BROWSER_SURFACE || url.search)
            throw new Error('Undeclared input/lease packet target');
          const value: unknown = JSON.parse(rawBody);
          if (inputMatch[2] === 'lease') {
            const leaseRequest = parseLiveSurfaceLeaseRequest(value);
            if (!leaseRequest) throw new Error('Invalid lease request');
            if (
              leaseRequest.action === 'open-input-source' &&
              phase === 'positive-control' &&
              !inputSource &&
              positiveIndex === 0
            ) {
              inputSource = randomUUID();
              packet.status = 200;
              record('source-open', { ...packet, sourceId: inputSource });
              return json(response, { sourceId: inputSource });
            }
            if (
              leaseRequest.action === 'close-input-source' &&
              phase === 'visual-controls' &&
              leaseRequest.sourceId === inputSource &&
              positiveIndex === 2
            ) {
              inputSource = undefined;
              packet.status = 200;
              record('source-close', { ...packet });
              response.writeHead(200, { 'content-type': 'application/json' });
              response.end(JSON.stringify({ success: true }));
              return;
            }
            const reply: LiveSurfaceLeaseResult = {
              ok: false,
              code: 'not-holder',
              lease: leaseFor(surfaceId),
            };
            packet.status = 403;
            packet.reply = reply;
            record('packet-reply', { ...packet });
            response.writeHead(403, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ success: false, data: reply }));
            throw new Error(
              'Unexpected lease packet during keyboard-only control',
            );
          }
          const batch = parseLiveSurfaceInputBatch(value);
          if (!batch) throw new Error('Invalid streamed input batch');
          if (phase !== 'positive-control') {
            packet.status = 403;
            const reply: LiveSurfaceInputResult = {
              ok: false,
              code: 'not-holder',
              accepted: 0,
              lease: leaseFor(surfaceId),
            };
            packet.reply = reply;
            record('packet-reply', { ...packet });
            response.writeHead(403, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ success: false, data: reply }));
            return;
          }
          const prior = leaseFor(surfaceId);
          if (!inputSource || batch.sourceId !== inputSource)
            throw new Error('Input did not use the registered source');
          if (batch.epoch !== prior.epoch)
            throw new Error('Positive control echoed a stale lease epoch');
          for (const event of batch.events) {
            if (
              JSON.stringify(event) !==
              JSON.stringify(positiveEvents[positiveIndex])
            )
              throw new Error(
                'Positive ArrowLeft down/up body or order mismatch',
              );
            positiveIndex += 1;
          }
          const lease: LiveSurfaceControlLease = {
            surfaceId,
            epoch: 1,
            fence: 1,
            holder: {
              kind: 'human',
              principal: 'operator',
              device: 'controlled-browser',
            },
            expiresAt: Date.now() + 60_000,
          };
          leases.set(surfaceId, lease);
          const reply: LiveSurfaceInputResult = {
            ok: true,
            accepted: batch.events.length,
            lease,
          };
          packet.status = 200;
          packet.reply = reply;
          record('packet-reply', { ...packet });
          for (const emit of emitters.values()) emit();
          return json(response, reply);
        }
        const projectQuery = url.search === '?projectSlug=alpha';
        if (method === 'GET' && path === '/api/projects' && !url.search)
          return json(response, [project]);
        if (method === 'GET' && path === '/api/projects/alpha' && !url.search)
          return json(response, projectConfig);
        // A personal Station's catalog: it lists the Browser and Device
        // entries it serves.
        if (method === 'GET' && path === '/api/feature-previews' && !url.search)
          return json(
            response,
            ['browser-experience', 'device-developer-loop', 'device-lab'].map(
              (id) => ({
                id,
                label: id,
                description: 'Now part of Station.',
                enabled: true,
                graduated: true,
              }),
            ),
          );
        if (
          method === 'GET' &&
          path === '/api/browser/projects/alpha/access' &&
          !url.search
        ) {
          const access: BrowserPaneAccessView = {
            projectId: project.id,
            role: 'operator',
            operator: true,
            principalKey: 'operator',
            browser: 'ready',
            canDrive: true,
            experiencePreviewEnabled: true,
          };
          return json(response, access);
        }
        if (
          method === 'GET' &&
          path === '/api/browser/sessions' &&
          projectQuery
        )
          return json(response, [browserSession]);
        if (
          method === 'GET' &&
          path === BROWSER_ROOT &&
          url.search === '?view=summary'
        )
          return json(response, browserSession);
        // The pane says how big it is; this page keeps the size it has.
        if (
          method === 'PUT' &&
          path === `${BROWSER_ROOT}/pane` &&
          !url.search &&
          /^[A-Za-z0-9_-]{8,64}$/.test(JSON.parse(rawBody).pane)
        )
          return json(response, browserSession);
        if (method === 'GET' && path === BROWSER_ROOT && !url.search)
          return json(response, {
            ...browserSession,
            history: {
              entries: [
                {
                  seq: 1,
                  at: STAMP,
                  kind: 'created',
                  actor: { kind: 'operator' },
                },
                ...browserSession.history.entries,
              ],
              total: 7,
            },
          } satisfies BrowserSessionView);
        if (
          method === 'GET' &&
          path === `${BROWSER_ROOT}/navigation` &&
          !url.search
        ) {
          const navigation: BrowserNavigationView = {
            generation: 1,
            title: 'Controlled capture',
            canGoBack: false,
            canGoForward: false,
          };
          return json(response, navigation);
        }
        if (
          method === 'GET' &&
          path === `${BROWSER_ROOT}/console` &&
          /^$|^\?after=\d+$/.test(url.search)
        ) {
          const consoleView: BrowserConsoleView = {
            entries: [],
            dropped: 0,
            latestSeq: 0,
            generation: 1,
            capturing: true,
          };
          return json(response, consoleView);
        }
        if (
          method === 'GET' &&
          path === `${BROWSER_ROOT}/screenshot` &&
          !url.search
        ) {
          screenshotCount += 1;
          if (holdBrowserScreenshot) {
            heldBrowser.add(response);
            response.once('close', () => heldBrowser.delete(response));
            record('held-browser-screenshot', { phase, screenshotCount });
            return;
          }
          response.writeHead(200, { 'content-type': 'image/png' });
          return response.end(browserPng);
        }
        if (
          method === 'GET' &&
          path === '/api/mobile-devices/hosts' &&
          projectQuery
        ) {
          const hosts: DeviceHostSummary[] = [
            { hostId: 'local', label: 'Local', kind: 'local' },
          ];
          return json(response, { hosts });
        }
        if (
          method === 'GET' &&
          path === `${DEVICE_ROOT}/devices` &&
          projectQuery
        )
          return json(response, device);
        if (
          method === 'GET' &&
          path === `${DEVICE_ROOT}/sessions` &&
          projectQuery
        )
          return json(response, { sessions: opened ? [session] : [] });
        if (
          method === 'POST' &&
          (path === `${TARGET_ROOT}/sessions` ||
            path === `${TARGET_ROOT}/capture`) &&
          projectQuery
        ) {
          if (rawBody !== '{}')
            throw new Error(`Unexpected fixture body: ${rawBody}`);
          if (path.endsWith('/sessions')) {
            opened = true;
            return json(response, session);
          }
          captureCount += 1;
          if ((comprehensive && captureCount === 1) || captureCount === 2) {
            held.add(response);
            response.once('close', () => held.delete(response));
            return;
          }
          if (!comprehensive && captureCount === 1) return refuse(response);
          return json(response, capture);
        }
        const match = /^\/api\/live-surfaces\/([^/]+)\/frames$/.exec(path);
        const surfaceId = match ? decodeURIComponent(match[1]!) : '';
        const streamKeys = [
          'projectSlug',
          'maxFps',
          'quality',
          'maxWidth',
          'maxHeight',
          'codec',
          'agentActions',
          ...(surfaceId === DEVICE_SURFACE &&
          url.searchParams.getAll('fold').length === 1 &&
          url.searchParams.get('fold') === '1'
            ? ['fold']
            : []),
        ];
        if (
          method === 'GET' &&
          (surfaceId === DEVICE_SURFACE || surfaceId === BROWSER_SURFACE) &&
          url.searchParams.get('projectSlug') ===
            (surfaceId === DEVICE_SURFACE ? 'alpha' : null) &&
          [...url.searchParams.keys()].every((name) =>
            streamKeys.includes(name),
          )
        )
          return sendStream(response, surfaceId);
        // Every undeclared method/path/body fails closed, never an empty success.
        unexpected.push(route);
        response.writeHead(501, { 'content-type': 'application/json' });
        return response.end(
          JSON.stringify({ success: false, error: 'Undeclared fixture route' }),
        );
      }
      if (method !== 'GET' || !assets)
        throw new Error(`Undeclared asset request: ${method} ${path}`);
      if (path === '/projects/alpha') {
        response.writeHead(200, { 'content-type': 'text/html' });
        return response.end(assets.html);
      }
      let bytes = assets.files.get(path);
      if (!bytes) {
        const decoded = decodeURIComponent(path);
        const candidate = resolve(assets.publicRoot, '.' + decoded);
        const boundary = relative(assets.publicRoot, candidate);
        if (
          boundary.startsWith('..') ||
          isAbsolute(boundary) ||
          !existsSync(candidate) ||
          !statSync(candidate).isFile()
        )
          throw new Error(`Undeclared production asset: ${path}`);
        const actual = realpathSync(candidate);
        const actualBoundary = relative(assets.publicRoot, actual);
        if (actualBoundary.startsWith('..') || isAbsolute(actualBoundary))
          throw new Error('Public asset escaped canonical public directory');
        bytes = readFileSync(actual);
        const retained = join(output, 'public', actualBoundary);
        mkdirSync(dirname(retained), { recursive: true });
        writeFileSync(retained, bytes);
        record('public-asset', {
          path,
          source: actualBoundary,
          retained,
          sha256: sha256(bytes),
          bytes: bytes.byteLength,
        });
      }
      const mime = UI_MIME_TYPES[extname(path)];
      if (!mime) throw new Error(`Undeclared asset MIME: ${path}`);
      record('served-asset', {
        path,
        sha256: sha256(bytes),
        bytes: bytes.byteLength,
      });
      response.writeHead(200, { 'content-type': mime });
      return response.end(bytes);
    })().catch((error: unknown) => {
      errors.push(String(error));
      try {
        record('server-error', {
          context: contextLabel,
          phase,
          error: String(error),
        });
      } catch (recordError) {
        errors.push(`Server evidence write failed: ${String(recordError)}`);
      }
      response.destroy(error instanceof Error ? error : undefined);
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  try {
    const require = createRequire(join(ROOT, 'package.json'));
    const core = dirname(require.resolve('playwright-core/package.json'));
    const metadata = JSON.parse(
      readFileSync(join(core, 'browsers.json'), 'utf8'),
    ) as {
      browsers: Array<{
        name: string;
        revision: string;
        browserVersion: string;
      }>;
    };
    const pinned = metadata.browsers.find((entry) => entry.name === 'chromium');
    if (!pinned || !/^\d+$/.test(pinned.revision) || !pinned.browserVersion)
      throw new Error('Playwright does not identify its Chromium build.');
    // Playwright chooses the cache root. The executable depth varies by platform.
    const executable = chromium.executablePath();
    const revisionDir = `chromium-${pinned.revision}`;
    let installation = dirname(executable);
    while (basename(installation) !== revisionDir) {
      const parent = dirname(installation);
      if (parent === installation)
        throw new Error(
          `Expected Playwright Chromium under ${revisionDir}: ${executable}`,
        );
      installation = parent;
    }
    expect(
      existsSync(join(installation, 'INSTALLATION_COMPLETE')),
      `Incomplete Playwright installation: ${installation}`,
    ).toBe(true);
    expect(existsSync(executable), `Missing Chromium: ${executable}`).toBe(
      true,
    );
    writeFileSync(
      join(output, 'identity.json'),
      JSON.stringify(
        {
          ...binding,
          runId,
          executable,
          browserMetadata: sha256(readFileSync(join(core, 'browsers.json'))),
          suppliedPixels: {
            browser: sha256(browserPng),
            device: sha256(devicePng),
          },
        },
        null,
        2,
      ),
    );
    assets = await productionAssets(temporary, output, record);
    await new Promise<void>((done, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        done();
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing loopback port');
    expect([3000, 3141]).not.toContain(address.port);
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({
      executablePath: executable,
      headless: true,
      timeout: 20_000,
    });
    browserVersion = browser.version();
    expect(browserVersion).toBe(pinned.browserVersion);
    const variants = [
      { width: 390, height: 844, theme: 'dark' },
      { width: 390, height: 844, theme: 'light' },
      { width: 1440, height: 900, theme: 'dark' },
      { width: 1440, height: 900, theme: 'light' },
    ] as const;
    for (const variant of variants) {
      for (const state of [
        'browser-capture-menu',
        'browser-ready',
        'browser-more-menu',
        'browser-history',
        'device-more-menu',
        'device-capture-menu',
        'device-retry-focus',
        'device-retry-pending',
        'device-recovered',
      ])
        planned.push(`${variant.width}-${variant.theme}:${state}`);
    }
    planned.push('390-dark:ordinary-ArrowLeft-delivered-not-device-effect');
    planned.push('390-dark:first-chord-no-forward');
    planned.push('390-dark:held-repeat-chord-no-forward');
    for (const [index, variant] of variants.entries()) {
      comprehensive = index === 0;
      captureCount = 0;
      screenshotCount = 0;
      opened = false;
      downloads = 0;
      phase = 'visual-controls';
      leases.clear();
      positiveIndex = 0;
      const contextPacketBaseline = packets.length;
      contextLabel = `${variant.width}-${variant.theme}`;
      let variantCaught = false;
      let variantFailure: unknown;
      const cleanupBaseline = cleanupErrors.length;
      try {
        context = await browser.newContext({
          viewport: { width: variant.width, height: variant.height },
          deviceScaleFactor: 1,
          acceptDownloads: true,
          colorScheme: variant.theme,
        });
        ownedContexts.add(context);
        const ownedContext = context;
        context.once('close', () => ownedContexts.delete(ownedContext));
        await context.tracing.start({
          screenshots: true,
          snapshots: true,
          sources: true,
        });
        traceActive = true;
        await context.route('**/*', async (route) => {
          if (new URL(route.request().url()).origin === origin)
            return route.continue();
          unexpected.push(`External request ${route.request().url()}`);
          await route.abort();
        });
        page = await context.newPage();
        page.setDefaultTimeout(ACTION_MS);
        page.on('pageerror', (error) => errors.push(error.message));
        const focusPrefix = `station-focus-${runId}:`;
        const observedPage = page;
        let focusMessages = 0;
        const collectFocus = (message: ConsoleMessage) => {
          if (message.type() !== 'debug') return;
          const text = message.text();
          if (!text.startsWith(focusPrefix)) return;
          try {
            if (text.length > 8_192 || focusMessages >= 129)
              throw new Error('Passive focus observation exceeded its bound');
            focusMessages += 1;
            const observation: unknown = JSON.parse(
              text.slice(focusPrefix.length),
            );
            record('passive-focus', { context: contextLabel, observation });
          } catch {
            errors.push('Passive focus observation collection failed');
          }
        };
        observedPage.on('console', collectFocus);
        detachFocusObservation = () => {
          observedPage.off('console', collectFocus);
          record('passive-focus-detached', {
            context: contextLabel,
            messages: focusMessages,
          });
        };
        await observedPage.addInitScript(
          ({ prefix, modules }) => {
            const knownModules = new Set(modules);
            const knownLabels = new Set([
              'Address',
              'Capture page',
              'More browser actions',
              'Dismiss screenshot',
              'Capture device',
              'Save screenshot',
              'Try again',
              'Home',
              'Back',
            ]);
            const knownTags = new Set([
              'INPUT',
              'BUTTON',
              'TEXTAREA',
              'A',
              'BODY',
              'HTML',
              'DIV',
              'SECTION',
              'MAIN',
              'NAV',
              'SPAN',
            ]);
            let observed = 0;
            let omitted = 0;
            let withoutModuleFrames = 0;
            const identityOf = (target: EventTarget | null) => {
              if (!(target instanceof Element)) return null;
              const label = target.getAttribute('aria-label');
              return {
                tag: knownTags.has(target.tagName) ? target.tagName : 'OTHER',
                ariaLabel:
                  label === null
                    ? null
                    : knownLabels.has(label)
                      ? label
                      : '[redacted]',
              };
            };
            const observe = (event: FocusEvent) => {
              if (observed >= 128) {
                omitted += 1;
                return;
              }
              observed += 1;
              const rawStack =
                new Error('Passive focus observation').stack ?? '';
              const moduleFrames: Array<{
                module: string;
                line: number;
                column: number;
              }> = [];
              for (const frame of rawStack.slice(0, 16_384).split('\n')) {
                const match = /\/([^/\s()]+\.js):(\d+):(\d+)\)?$/.exec(frame);
                if (!match || !knownModules.has(match[1]!)) continue;
                moduleFrames.push({
                  module: match[1]!,
                  line: Number(match[2]),
                  column: Number(match[3]),
                });
                if (moduleFrames.length === 8) break;
              }
              if (!moduleFrames.length) withoutModuleFrames += 1;
              console.debug(
                prefix +
                  JSON.stringify({
                    kind: event.type,
                    sequence: observed,
                    timestamp: performance.now(),
                    eventTimestamp: event.timeStamp,
                    target: identityOf(event.target),
                    relatedTarget: identityOf(event.relatedTarget),
                    moduleFrames,
                    stackTruncated: rawStack.length > 16_384,
                    attribution: moduleFrames.length
                      ? 'module-frames-observed-not-cause-verdict'
                      : 'unavailable-no-recognized-module-frame',
                  }),
              );
            };
            document.addEventListener('focusin', observe, {
              capture: true,
              passive: true,
            });
            document.addEventListener('focusout', observe, {
              capture: true,
              passive: true,
            });
            window.addEventListener(
              'browser-device-fixture-dispose',
              () => {
                document.removeEventListener('focusin', observe, true);
                document.removeEventListener('focusout', observe, true);
                console.debug(
                  prefix +
                    JSON.stringify({
                      kind: 'passive-focus-closed',
                      timestamp: performance.now(),
                      observed,
                      omitted,
                      withoutModuleFrames,
                    }),
                );
              },
              { once: true },
            );
          },
          {
            prefix: focusPrefix,
            modules: [...assets.files.keys()]
              .filter((path) => path.endsWith('.js'))
              .map((path) => path.slice(path.lastIndexOf('/') + 1)),
          },
        );
        page.on('download', () => {
          downloads += 1;
        });
        const label = `${variant.width}-${variant.theme}`;
        const shot = async (state: string) => {
          const root = state.includes('menu')
            ? page!.getByRole('menu')
            : page!.locator('.browser-pane, .device-pane').first();
          await settle(root, `${label}:${state}`, record);
          record('state-observation', {
            label,
            state,
            errors: [...errors],
            unexpected: [...unexpected],
          });
          expect(errors).toEqual([]);
          expect(unexpected).toEqual([]);
          expect(
            await page!.locator('main').getAttribute('data-authority-current'),
          ).toBe('true');
          const name = `${label}-${state}.png`;
          const bytes = await page!.screenshot({ path: join(output, name) });
          const appearance = await page!.evaluate(() => ({
            background: getComputedStyle(document.body).backgroundColor,
            focus: document.activeElement?.getAttribute('aria-label') ?? null,
            width: document.documentElement.scrollWidth,
          }));
          record('screenshot-appearance', { label, state, ...appearance });
          expect(appearance.width).toBeLessThanOrEqual(variant.width);
          captures.push({
            path: name,
            sha256: sha256(bytes),
            bytes: bytes.byteLength,
            background: appearance.background,
            focus: appearance.focus,
          });
          reached.push(`${label}:${state}`);
        };
        await page.goto(`${origin}/projects/alpha?theme=${variant.theme}`);
        await page.locator('main[data-authority-current="true"]').waitFor();
        expect(
          await page.locator('main').getAttribute('data-authority-origin'),
        ).toBe(origin);
        expect(await page.locator('html').getAttribute('data-theme')).toBe(
          variant.theme,
        );
        const canvas = page.getByTestId('live-surface-canvas');
        await expect
          .poll(() =>
            canvas.evaluate((element) => (element as HTMLCanvasElement).width),
          )
          .toBe(800);
        const browserCapture = page.getByRole('button', {
          name: 'Capture page',
          exact: true,
        });
        await tabTo(page, browserCapture);
        await geometry(browserCapture, page, `${label}:browserCapture`, record);
        await page.keyboard.press('Enter');
        const screenshot = page.getByRole('menuitem', {
          name: 'Screenshot',
          exact: true,
        });
        await expect.poll(() => focused(screenshot)).toBe(true);
        await geometry(screenshot, page, `${label}:screenshot`, record);
        await shot('browser-capture-menu');
        await page.keyboard.press('Enter');
        await page.getByText('Screenshot ready.', { exact: true }).waitFor();
        expect(screenshotCount).toBe(1);
        await shot('browser-ready');
        await tabTo(
          page,
          page.getByRole('button', { name: 'Dismiss screenshot' }),
        );
        await page.keyboard.press('Space');
        if (comprehensive) {
          const keyboard = page.locator('[data-live-surface-keyboard]');
          await tabTo(page, keyboard);
          const receiver = await keyboard.evaluate((element) => {
            const stage = element.closest('.live-surface__stage');
            const style = stage ? getComputedStyle(stage) : null;
            return {
              connected: element.isConnected,
              active: document.activeElement === element,
              textarea: element instanceof HTMLTextAreaElement,
              readonly: (element as HTMLTextAreaElement).readOnly,
              focusVisible: element.matches(':focus-visible'),
              stage: stage
                ? {
                    connected: stage.isConnected,
                    visible:
                      stage.getClientRects().length > 0 &&
                      style?.visibility === 'visible',
                    outline: style?.outline,
                    boxShadow: style?.boxShadow,
                  }
                : null,
            };
          });
          record('keyboard-receiver', { label, receiver });
          expect(
            receiver.connected && receiver.active && receiver.textarea,
          ).toBe(true);
          expect(receiver.readonly).toBe(false);
          expect(receiver.focusVisible && receiver.stage?.visible).toBe(true);
          phase = 'positive-control';
          const positiveBaseline = packets.length;
          await page.keyboard.press('ArrowLeft');
          await expect.poll(() => positiveIndex).toBe(2);
          expect(await focused(keyboard)).toBe(true);
          await settle(
            page.locator('.browser-pane'),
            `${label}:positive-control`,
            record,
          );
          const [registration, ...positivePackets] =
            packets.slice(positiveBaseline);
          expect(registration?.path.endsWith('/lease')).toBe(true);
          expect(registration?.status).toBe(200);
          expect(JSON.parse(registration!.body)).toEqual({
            action: 'open-input-source',
          });
          record('positive-control-complete', {
            label,
            packets: positivePackets,
            lease: leaseFor(BROWSER_SURFACE),
          });
          expect(errors).toEqual([]);
          expect(
            positivePackets.every((packet) => packet.path.endsWith('/input')),
          ).toBe(true);
          expect(
            positivePackets.reduce((sum, packet) => {
              const reply = packet.reply;
              if (!reply || !reply.ok || !('accepted' in reply))
                throw new Error('Positive control has no accepted input reply');
              return sum + reply.accepted;
            }, 0),
          ).toBe(2);
          expect(
            positivePackets.every(
              (packet) => packet.status === 200 && packet.reply?.ok,
            ),
          ).toBe(true);
          expect(leaseFor(BROWSER_SURFACE)).toMatchObject({
            epoch: 1,
            fence: 1,
            holder: {
              kind: 'human',
              principal: 'operator',
              device: 'controlled-browser',
            },
          });
          reached.push(
            `${label}:ordinary-ArrowLeft-delivered-not-device-effect`,
          );
          holdBrowserScreenshot = true;
          phase = 'first-chord';
          const firstBaseline = packets.length;
          await page.keyboard.press('ControlOrMeta+Shift+S');
          await expect.poll(() => screenshotCount).toBe(2);
          await settle(
            page.locator('.browser-pane'),
            `${label}:first-chord-held`,
            record,
          );
          record('chord-packets', {
            label,
            phase,
            baseline: firstBaseline,
            packets: packets.slice(firstBaseline),
          });
          expect(packets.slice(firstBaseline)).toEqual([]);
          expect(heldBrowser.size).toBe(1);
          expect(await focused(keyboard)).toBe(true);
          reached.push(`${label}:first-chord-no-forward`);
          phase = 'held-repeat-chord';
          const repeatBaseline = packets.length;
          await page.keyboard.press('ControlOrMeta+Shift+S');
          await settle(
            page.locator('.browser-pane'),
            `${label}:repeat-chord-held`,
            record,
          );
          record('chord-packets', {
            label,
            phase,
            baseline: repeatBaseline,
            packets: packets.slice(repeatBaseline),
          });
          expect(packets.slice(repeatBaseline)).toEqual([]);
          expect(screenshotCount).toBe(2);
          expect(await focused(keyboard)).toBe(true);
          reached.push(`${label}:held-repeat-chord-no-forward`);
          for (const response of heldBrowser) {
            response.writeHead(200, { 'content-type': 'image/png' });
            response.end(browserPng);
          }
          holdBrowserScreenshot = false;
          phase = 'visual-controls';
          await page.getByText('Screenshot ready.', { exact: true }).waitFor();
        }
        const more = page.getByRole('button', {
          name: 'More browser actions',
          exact: true,
        });
        await tabTo(page, more);
        await page.keyboard.press('Enter');
        const sessionsItem = page.getByRole('menuitem', {
          name: 'Sessions',
          exact: true,
        });
        await keyTo(page, sessionsItem, 'ArrowDown');
        await shot('browser-more-menu');
        await page.keyboard.press('Enter');
        const history = page.getByRole('button', {
          name: 'Show full history',
          exact: true,
        });
        await tabTo(page, history);
        await page.keyboard.press('Enter');
        await page
          .getByRole('button', { name: 'Show recent actions', exact: true })
          .waitFor();
        await page
          .getByText('2 repeats are folded into the entries above.', {
            exact: true,
          })
          .waitFor();
        await page
          .getByText('3 older entries are no longer kept.', { exact: true })
          .waitFor();
        const recentActions = page.getByRole('button', {
          name: 'Show recent actions',
          exact: true,
        });
        const readHistoryVisibility = () =>
          recentActions.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            const outline =
              style.outlineStyle === 'none'
                ? 0
                : Math.max(
                    0,
                    (Number.parseFloat(style.outlineWidth) || 0) +
                      (Number.parseFloat(style.outlineOffset) || 0),
                  );
            const clips = [];
            for (
              let ancestor = element.parentElement;
              ancestor;
              ancestor = ancestor.parentElement
            ) {
              const css = getComputedStyle(ancestor);
              const x = /^(auto|scroll|hidden|clip)$/.test(css.overflowX);
              const y = /^(auto|scroll|hidden|clip)$/.test(css.overflowY);
              if (!x && !y) continue;
              const box = ancestor.getBoundingClientRect();
              const left = box.left + ancestor.clientLeft;
              const top = box.top + ancestor.clientTop;
              clips.push({
                tag: ancestor.tagName,
                className: ancestor.getAttribute('class'),
                x,
                y,
                left,
                top,
                right: left + ancestor.clientWidth,
                bottom: top + ancestor.clientHeight,
                scrollTop: ancestor.scrollTop,
              });
            }
            return {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              outline,
              active: document.activeElement === element,
              focusVisible: element.matches(':focus-visible'),
              clips,
            };
          });
        record('history-control-visibility-before-settlement', {
          label,
          ...(await readHistoryVisibility()),
        });
        await geometry(recentActions, page, `${label}:history-toggle`, record);
        const historyVisibility = await readHistoryVisibility();
        record('history-control-visibility', { label, ...historyVisibility });
        expect(historyVisibility.active).toBe(true);
        expect(historyVisibility.focusVisible).toBe(true);
        for (const clip of historyVisibility.clips) {
          if (clip.x) {
            expect(
              historyVisibility.left - historyVisibility.outline,
            ).toBeGreaterThanOrEqual(clip.left - 1);
            expect(
              historyVisibility.right + historyVisibility.outline,
            ).toBeLessThanOrEqual(clip.right + 1);
          }
          if (clip.y) {
            expect(
              historyVisibility.top - historyVisibility.outline,
            ).toBeGreaterThanOrEqual(clip.top - 1);
            expect(
              historyVisibility.bottom + historyVisibility.outline,
            ).toBeLessThanOrEqual(clip.bottom + 1);
          }
        }
        await shot('browser-history');
        await tabTo(
          page,
          page.getByRole('button', { name: 'Show device', exact: true }),
        );
        await page.keyboard.press('Enter');
        const open = page.getByRole('button', {
          name: 'Open Pixel 10 Pro XL',
          exact: true,
        });
        await tabTo(page, open);
        await page.keyboard.press('Enter');
        await expect
          .poll(() =>
            canvas.evaluate((element) => (element as HTMLCanvasElement).width),
          )
          .toBe(390);
        const home = page.getByRole('button', { name: 'Home', exact: true });
        const deviceCapture = page.getByRole('button', {
          name: 'Capture device',
          exact: true,
        });
        const deviceMore = page.getByRole('button', {
          name: 'More Pixel 10 Pro XL actions',
          exact: true,
        });
        await tabTo(page, home);
        await keyTo(page, deviceMore, 'ArrowRight');
        await page.keyboard.press('Enter');
        const float = page.getByRole('menuitem', {
          name: 'Float in the next chat you open',
          exact: true,
        });
        expect(await float.isEnabled()).toBe(true);
        expect(await float.isVisible()).toBe(true);
        await shot('device-more-menu');
        await page.keyboard.press('Escape');
        expect(await focused(deviceMore)).toBe(true);
        await page.keyboard.press('Home');
        expect(await focused(home)).toBe(true);
        await keyTo(page, deviceCapture, 'ArrowRight');
        await geometry(deviceCapture, page, `${label}:deviceCapture`, record);
        await page.keyboard.press('Space');
        const save = page.getByRole('menuitem', {
          name: 'Save screenshot',
          exact: true,
        });
        await expect.poll(() => focused(save)).toBe(true);
        await geometry(save, page, `${label}:save`, record);
        await shot('device-capture-menu');
        await page.keyboard.press('Enter');
        await expect.poll(() => captureCount).toBe(1);
        if (comprehensive) {
          expect(held.size).toBe(1);
          for (const response of held) refuse(response);
        }
        const retry = page.getByRole('button', {
          name: 'Try again',
          exact: true,
        });
        await retry.waitFor();
        expect(downloads).toBe(0);
        await tabTo(page, retry);
        await geometry(retry, page, `${label}:retry`, record);
        expect(
          await retry.evaluate((element) => element.matches(':focus-visible')),
        ).toBe(true);
        await shot('device-retry-focus');
        await page.keyboard.press('Enter');
        await expect.poll(() => captureCount).toBe(2);
        await expect.poll(() => retry.getAttribute('aria-busy')).toBe('true');
        expect(await retry.getAttribute('aria-disabled')).toBe('true');
        expect(
          await retry.evaluate(
            (element) =>
              element instanceof HTMLButtonElement &&
              !element.matches(':disabled'),
          ),
        ).toBe(true);
        expect(await focused(retry)).toBe(true);
        if (comprehensive) {
          await page.keyboard.press('Enter');
          await page.keyboard.press('Space');
          await page.keyboard.press('ControlOrMeta+Shift+S');
        }
        await shot('device-retry-pending');
        expect(captureCount).toBe(2);
        expect(downloads).toBe(0);
        expect(
          await page
            .getByText('Screenshot could not be saved', { exact: true })
            .count(),
        ).toBe(1);
        expect(held.size).toBe(1);
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          (async () => {
            if (comprehensive) {
              for (const response of held) refuse(response);
              await expect
                .poll(() => retry.getAttribute('aria-busy'))
                .toBe('false');
              expect(await focused(retry)).toBe(true);
              expect(
                await page
                  .getByText('Screenshot could not be saved', { exact: true })
                  .count(),
              ).toBe(1);
              expect(downloads).toBe(0);
              await page!.keyboard.press('Space');
            } else {
              for (const response of held) json(response, capture);
            }
          })(),
        ]);
        const downloaded = join(output, `${label}-device-download.png`);
        await download.saveAs(downloaded);
        expect(sha256(readFileSync(downloaded))).toBe(sha256(devicePng));
        expect(await download.failure()).toBeNull();
        await expect.poll(() => downloads).toBe(1);
        await retry.waitFor({ state: 'hidden' });
        expect(captureCount).toBe(comprehensive ? 3 : 2);
        await shot('device-recovered');
        await expect.poll(() => inputSource).toBeUndefined();
        const unexpectedPackets = packets
          .slice(contextPacketBaseline)
          .filter((packet) => packet.phase !== 'positive-control');
        record('context-packet-inventory', {
          label,
          packets: packets.slice(contextPacketBaseline),
        });
        expect(unexpectedPackets).toHaveLength(comprehensive ? 1 : 0);
        if (comprehensive) {
          const closed = unexpectedPackets[0]!;
          expect(closed.path.endsWith('/lease')).toBe(true);
          expect(closed.status).toBe(200);
          expect(JSON.parse(closed.body).action).toBe('close-input-source');
        }
        await page.evaluate(() =>
          window.dispatchEvent(new Event('browser-device-fixture-dispose')),
        );
        expect(
          await page.locator('html').getAttribute('data-fixture-disposed'),
        ).toBe('true');
        await expect.poll(() => streams.size).toBe(0);
        expect(errors).toEqual([]);
        expect(unexpected).toEqual([]);
      } catch (error) {
        variantCaught = true;
        variantFailure = error;
      } finally {
        if (variantCaught && page && !page.isClosed()) {
          await clean('failure screenshot', () =>
            page!.screenshot({
              path: join(output, `${contextLabel}-failure-natural.png`),
              timeout: 5_000,
            }),
          );
          await clean('failure HTML', async () =>
            writeFileSync(
              join(output, `${contextLabel}-failure.html`),
              await page!.content(),
            ),
          );
        }
        await closeContext();
      }
      if (variantCaught) throw variantFailure;
      if (cleanupErrors.length > cleanupBaseline)
        throw new Error(`Context cleanup incomplete: ${contextLabel}`);
    }
    expect(captures).toHaveLength(36);
    const dark = captures.find(
      (entry) => entry.path === '390-dark-browser-ready.png',
    );
    const light = captures.find(
      (entry) => entry.path === '390-light-browser-ready.png',
    );
    expect(dark?.background).not.toBe(light?.background);
  } catch (error) {
    caught = true;
    failure = error;
  } finally {
    await closeContext();
    for (const [response, timer] of streams) {
      await clean('stream', () => {
        clearInterval(timer);
        response.end();
      });
    }
    await clean('browser', () => browser?.close());
    await clean('HTTP', async () => {
      const closed = new Promise<void>((done, reject) => {
        server.close((error) =>
          error &&
          (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING'
            ? reject(error)
            : done(),
        );
      });
      for (const socket of sockets) socket.destroy();
      await closed;
    });
    await clean('socket/stream/held settlement', async () => {
      const deadline = Date.now() + ACTION_MS;
      while (sockets.size || streams.size || held.size || heldBrowser.size) {
        if (Date.now() >= deadline)
          throw new Error('Owned socket/stream/response remains');
        await new Promise<void>((done) => setTimeout(done, 20));
      }
    });
    await clean('temporary', () => {
      const resolved = realpathSync(temporary);
      if (
        resolved !== temporary ||
        !resolved
          .split(/[\\/]/)
          .at(-1)
          ?.startsWith('station-browser-device-capture-')
      )
        throw new Error('Refusing cleanup outside exact owned temporary path');
      rmSync(resolved, { recursive: true });
      if (existsSync(temporary))
        throw new Error('Owned temporary directory remains');
    });
    if (server.listening || browser?.isConnected() || ownedContexts.size)
      cleanupErrors.push({
        label: 'orphan guard',
        error: new Error('Owned server/browser remains'),
      });
    await clean('receipt', () => {
      const artifactIdentity = sha256(
        JSON.stringify({ binding, runId, evidence }),
      );
      writeFileSync(
        join(output, 'receipt.json'),
        JSON.stringify(
          {
            runId,
            artifactIdentity,
            product: binding.product,
            driver: binding.driver,
            fixture: binding.fixture,
            browserVersion,
            verdict:
              caught ||
              cleanupErrors.length ||
              errors.length ||
              unexpected.length
                ? 'FAIL'
                : 'PASS',
            caught,
            failure: failure instanceof Error ? failure.stack : String(failure),
            reached,
            unreached: planned.filter(
              (checkpoint) => !reached.includes(checkpoint),
            ),
            captures,
            requests,
            packets,
            errors,
            unexpected,
            cleanupErrors: cleanupErrors.map((entry) => ({
              label: entry.label,
              error: String(entry.error),
            })),
            cleanup: {
              temporaryRemoved: !existsSync(temporary),
              sockets: sockets.size,
              streams: streams.size,
              held: held.size,
              heldBrowser: heldBrowser.size,
              serverListening: server.listening,
              browserConnected: browser?.isConnected() ?? false,
              contexts: ownedContexts.size,
            },
            limits:
              'Production component render, supplied HTTP outcomes, encoded fixture pixels and browser keyboard delivery only. No device effect, backend authorization enforcement, native/provider/physical device/full-app/release proof.',
          },
          null,
          2,
        ),
      );
    });
  }
  if (cleanupErrors.length)
    throw new AggregateError(
      [
        ...(caught ? [failure] : []),
        ...cleanupErrors.map((entry) => entry.error),
      ],
      'Browser/device primary failure and owned cleanup failures',
    );
  if (caught) throw failure;
  if (errors.length || unexpected.length)
    throw new Error('Browser/device transport or page diagnostics failed');
}, 180_000);
