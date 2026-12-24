import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  FeaturePreviewNotOfferedError,
  FeaturePreviewRegistry,
  featurePreviewStatePath,
} from '../feature-preview-registry.js';

vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      acquireFileMutationLockAsync: (lock: string) =>
        actual.acquireFileMutationLockAsync(lock, {
          birthFingerprint: () => 'feature-preview-registry-test',
        }),
    };
  },
);

const directories: string[] = [];
const logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};

function home(): string {
  const directory = mkdtempSync(join(tmpdir(), 'station-feature-previews-'));
  directories.push(directory);
  return directory;
}

function bindProbe(registry: FeaturePreviewRegistry) {
  return registry.bind({
    id: 'probe',
    label: 'Probe',
    description: 'Selects a real branch.',
  });
}

function selectProbe(
  selector: ReturnType<typeof bindProbe>,
): 'probed' | 'skipped' {
  return selector.select({
    enabled: () => 'probed',
    disabled: () => 'skipped',
  });
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  vi.clearAllMocks();
});

describe('FeaturePreviewRegistry', () => {
  test('a bound consumer enters the catalog before its branch runs', () => {
    const registry = new FeaturePreviewRegistry(home(), logger);

    expect(registry.list()).toEqual([
      expect.objectContaining({ id: 'task-review', enabled: false }),
      expect.objectContaining({ id: 'several-model-start', enabled: false }),
      expect.objectContaining({ id: 'send-and-start-another', enabled: false }),
      expect.objectContaining({ id: 'citations', enabled: false }),
      expect.objectContaining({ id: 'draft-references', enabled: false }),
      expect.objectContaining({
        id: 'adaptive-skill-questions',
        enabled: false,
      }),
      expect.objectContaining({ id: 'task-capabilities', enabled: false }),
      expect.objectContaining({ id: 'global-find', enabled: false }),
      expect.objectContaining({ id: 'station-voice', enabled: false }),
      expect.objectContaining({ id: 'notification-inbox', enabled: false }),
      expect.objectContaining({ id: 'task-inbox-actions', enabled: false }),
      expect.objectContaining({ id: 'task-collaboration', enabled: false }),
      expect.objectContaining({ id: 'conversation-mcp', enabled: false }),
      expect.objectContaining({
        id: 'station-fleet-dashboard',
        enabled: false,
      }),
      expect.objectContaining({ id: 'navigation-history', enabled: false }),
      expect.objectContaining({ id: 'ops-cockpit', enabled: false }),
      expect.objectContaining({ id: 'chat-workspace', enabled: false }),
      expect.objectContaining({ id: 'pull-request-workspace', enabled: false }),
      expect.objectContaining({ id: 'apps-library', enabled: false }),
      expect.objectContaining({ id: 'native-attention-badge', enabled: false }),
      expect.objectContaining({ id: 'linux-tray-actions', enabled: false }),
      expect.objectContaining({ id: 'native-project-browser', enabled: false }),
      expect.objectContaining({
        id: 'inline-browser-activity',
        enabled: false,
      }),
      expect.objectContaining({
        id: 'integration-content-trust',
        enabled: false,
      }),
      expect.objectContaining({ id: 'continue-in-project', enabled: false }),
      expect.objectContaining({ id: 'prompt-links', enabled: false }),
      expect.objectContaining({
        id: 'engine-launch-settings',
        label: 'Engine program and environment',
        enabled: false,
      }),
      expect.objectContaining({ id: 'usage-views', enabled: false }),
    ]);
    const probe = bindProbe(registry);
    expect(registry.list()).toEqual([
      expect.objectContaining({ id: 'task-review', enabled: false }),
      expect.objectContaining({ id: 'several-model-start', enabled: false }),
      expect.objectContaining({ id: 'send-and-start-another', enabled: false }),
      expect.objectContaining({ id: 'citations', enabled: false }),
      expect.objectContaining({ id: 'draft-references', enabled: false }),
      expect.objectContaining({
        id: 'adaptive-skill-questions',
        enabled: false,
      }),
      expect.objectContaining({ id: 'task-capabilities', enabled: false }),
      expect.objectContaining({ id: 'global-find', enabled: false }),
      expect.objectContaining({ id: 'station-voice', enabled: false }),
      expect.objectContaining({ id: 'notification-inbox', enabled: false }),
      expect.objectContaining({ id: 'task-inbox-actions', enabled: false }),
      expect.objectContaining({ id: 'task-collaboration', enabled: false }),
      expect.objectContaining({ id: 'conversation-mcp', enabled: false }),
      expect.objectContaining({
        id: 'station-fleet-dashboard',
        enabled: false,
      }),
      expect.objectContaining({ id: 'navigation-history', enabled: false }),
      expect.objectContaining({ id: 'ops-cockpit', enabled: false }),
      expect.objectContaining({ id: 'chat-workspace', enabled: false }),
      expect.objectContaining({ id: 'pull-request-workspace', enabled: false }),
      expect.objectContaining({ id: 'apps-library', enabled: false }),
      expect.objectContaining({ id: 'native-attention-badge', enabled: false }),
      expect.objectContaining({ id: 'linux-tray-actions', enabled: false }),
      expect.objectContaining({ id: 'native-project-browser', enabled: false }),
      expect.objectContaining({
        id: 'inline-browser-activity',
        enabled: false,
      }),
      expect.objectContaining({
        id: 'integration-content-trust',
        enabled: false,
      }),
      expect.objectContaining({ id: 'continue-in-project', enabled: false }),
      expect.objectContaining({ id: 'prompt-links', enabled: false }),
      expect.objectContaining({
        id: 'engine-launch-settings',
        label: 'Engine program and environment',
        enabled: false,
      }),
      expect.objectContaining({ id: 'usage-views', enabled: false }),
      expect.objectContaining({ id: 'probe', enabled: false }),
    ]);
    expect(selectProbe(probe)).toBe('skipped');
  });

  test('adaptive questions can be changed independently of chat workspace and draft references across restarts', async () => {
    const directory = home();
    const first = new FeaturePreviewRegistry(directory, logger);
    await first.setEnabled('chat-workspace', true);
    await first.setEnabled('draft-references', true);
    const enabled = () =>
      new FeaturePreviewRegistry(directory, logger)
        .list()
        .filter((row) => row.enabled)
        .map((row) => row.id);
    expect(enabled()).not.toContain('adaptive-skill-questions');
    await first.setEnabled('adaptive-skill-questions', true);
    expect(enabled()).toEqual(
      expect.arrayContaining([
        'chat-workspace',
        'draft-references',
        'adaptive-skill-questions',
      ]),
    );
    await first.setEnabled('adaptive-skill-questions', false);
    expect(enabled()).not.toContain('adaptive-skill-questions');
    expect(enabled()).toEqual(
      expect.arrayContaining(['chat-workspace', 'draft-references']),
    );
  });

  test('persists an enabled choice across a fresh registry and changes the consuming branch', async () => {
    const directory = home();
    const first = new FeaturePreviewRegistry(directory, logger);
    const firstProbe = bindProbe(first);
    expect(selectProbe(firstProbe)).toBe('skipped');
    expect(first.generation('probe')).toBe(0);

    await first.setEnabled('probe', true);
    expect(selectProbe(firstProbe)).toBe('probed');
    expect(first.generation('probe')).toBe(1);
    await first.setEnabled('probe', false);
    await first.setEnabled('probe', true);
    expect(first.generation('probe')).toBe(3);
    if (process.platform !== 'win32')
      expect(statSync(join(directory, 'config')).mode & 0o077).toBe(0);

    // A new registry is the restart boundary: it must read the durable state,
    // then the same consuming path (not a hand-built response) changes.
    const restarted = new FeaturePreviewRegistry(directory, logger);
    expect(selectProbe(bindProbe(restarted))).toBe('probed');
  });

  test('the quiet sidebar is the only shell, so its graduated id is never offered, even when an operator had turned it on', async () => {
    const directory = home();
    mkdirSync(join(directory, 'config'), { recursive: true });
    writeFileSync(
      featurePreviewStatePath(directory),
      JSON.stringify({ 'quiet-sidebar': { enabled: true } }),
    );
    const registry = new FeaturePreviewRegistry(directory, logger);

    expect(registry.list().map((preview) => preview.id)).not.toContain(
      'quiet-sidebar',
    );
    await expect(
      registry.setEnabled('quiet-sidebar', false),
    ).rejects.toBeInstanceOf(FeaturePreviewNotOfferedError);
  });

  test('the retired Chat apps preview stays hidden and refused while its saved choice is preserved', async () => {
    const directory = home();
    mkdirSync(join(directory, 'config'), { recursive: true });
    writeFileSync(
      featurePreviewStatePath(directory),
      JSON.stringify({ 'chat-apps': { enabled: true } }),
    );
    const registry = new FeaturePreviewRegistry(directory, logger);

    expect(registry.list().map((preview) => preview.id)).not.toContain(
      'chat-apps',
    );
    await expect(registry.setEnabled('chat-apps', true)).rejects.toBeInstanceOf(
      FeaturePreviewNotOfferedError,
    );
    // Changing another preview rewrites the store without discarding the
    // retired choice: removal hides the switch, it does not delete data.
    await registry.setEnabled('task-review', true);
    expect(
      JSON.parse(readFileSync(featurePreviewStatePath(directory), 'utf8')),
    ).toEqual({
      'chat-apps': { enabled: true },
      'task-review': { enabled: true },
    });
  });

  test('a saved Chat details choice is ignored: it folded into Chat workspace before release', async () => {
    const directory = home();
    mkdirSync(join(directory, 'config'), { recursive: true });
    writeFileSync(
      featurePreviewStatePath(directory),
      JSON.stringify({ 'chat-details': { enabled: true } }),
    );
    const registry = new FeaturePreviewRegistry(directory, logger);

    const ids = registry.list().map((preview) => preview.id);
    expect(ids).not.toContain('chat-details');
    // The saved choice does not turn on the preview it folded into.
    expect(registry.list()).toContainEqual(
      expect.objectContaining({ id: 'chat-workspace', enabled: false }),
    );
    expect(
      registry.chatWorkspace.select({
        enabled: () => 'on',
        disabled: () => 'off',
      }),
    ).toBe('off');
    await expect(
      registry.setEnabled('chat-details', true),
    ).rejects.toBeInstanceOf(FeaturePreviewNotOfferedError);
  });

  test('cannot toggle or list a persisted id that has no live consumer', async () => {
    const directory = home();
    const registry = new FeaturePreviewRegistry(directory, logger);
    mkdirSync(join(directory, 'config'), { recursive: true });
    writeFileSync(
      featurePreviewStatePath(directory),
      JSON.stringify({ orphaned: { enabled: true } }),
    );

    expect(registry.list()).toEqual([
      expect.objectContaining({ id: 'task-review', enabled: false }),
      expect.objectContaining({ id: 'several-model-start', enabled: false }),
      expect.objectContaining({ id: 'send-and-start-another', enabled: false }),
      expect.objectContaining({ id: 'citations', enabled: false }),
      expect.objectContaining({ id: 'draft-references', enabled: false }),
      expect.objectContaining({
        id: 'adaptive-skill-questions',
        enabled: false,
      }),
      expect.objectContaining({ id: 'task-capabilities', enabled: false }),
      expect.objectContaining({ id: 'global-find', enabled: false }),
      expect.objectContaining({ id: 'station-voice', enabled: false }),
      expect.objectContaining({ id: 'notification-inbox', enabled: false }),
      expect.objectContaining({ id: 'task-inbox-actions', enabled: false }),
      expect.objectContaining({ id: 'task-collaboration', enabled: false }),
      expect.objectContaining({ id: 'conversation-mcp', enabled: false }),
      expect.objectContaining({
        id: 'station-fleet-dashboard',
        enabled: false,
      }),
      expect.objectContaining({ id: 'navigation-history', enabled: false }),
      expect.objectContaining({ id: 'ops-cockpit', enabled: false }),
      expect.objectContaining({ id: 'chat-workspace', enabled: false }),
      expect.objectContaining({ id: 'pull-request-workspace', enabled: false }),
      expect.objectContaining({ id: 'apps-library', enabled: false }),
      expect.objectContaining({ id: 'native-attention-badge', enabled: false }),
      expect.objectContaining({ id: 'linux-tray-actions', enabled: false }),
      expect.objectContaining({ id: 'native-project-browser', enabled: false }),
      expect.objectContaining({
        id: 'inline-browser-activity',
        enabled: false,
      }),
      expect.objectContaining({
        id: 'integration-content-trust',
        enabled: false,
      }),
      expect.objectContaining({ id: 'continue-in-project', enabled: false }),
      expect.objectContaining({ id: 'prompt-links', enabled: false }),
      expect.objectContaining({
        id: 'engine-launch-settings',
        label: 'Engine program and environment',
        enabled: false,
      }),
      expect.objectContaining({ id: 'usage-views', enabled: false }),
    ]);
    await expect(registry.setEnabled('orphaned', false)).rejects.toBeInstanceOf(
      FeaturePreviewNotOfferedError,
    );
  });
});
