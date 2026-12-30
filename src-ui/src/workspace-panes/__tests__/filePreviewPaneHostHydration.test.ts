import { parseWorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import { expect, test } from 'vitest';
import {
  admitRestoredFilePreviewPaneInstance,
  createFilePreviewPaneInstance,
} from '../filePreviewPaneInstance';
import {
  filePreviewPaneStateStorageKey,
  readFilePreviewPaneState,
  writeFilePreviewPaneState,
} from '../filePreviewPaneStateStorage';
import {
  hydrateWorkspacePaneHost,
  workspacePaneHostStorageKey,
} from '../workspacePaneHostStorage';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
  };
}

function previewHost() {
  const target = storage();
  const projectId = 'project-uuid';
  const scope = {
    kind: 'project' as const,
    projectId,
    layoutId: 'coding',
  };
  const coding = parseWorkspacePaneInstance({
    version: '1.0',
    descriptorId: 'builtin:coding',
    instanceId: 'coding',
    stateKey: 'coding',
    boundContext: { projectId, sourceId: 'builtin:coding' },
  })!;
  const state = {
    version: '1.0' as const,
    projectSlug: 'demo',
    path: 'src/Build notes/main.ts',
    thread: 'session-copy',
    wrap: true,
  };
  const preview = createFilePreviewPaneInstance(
    state,
    projectId,
    'a'.repeat(32),
  )!;
  target.setItem(
    workspacePaneHostStorageKey(scope, 'coding-host'),
    JSON.stringify({
      version: '1.1',
      id: 'coding-host',
      scope,
      instances: [coding, preview],
      root: {
        type: 'tabs',
        id: 'root',
        instanceIds: [coding.instanceId, preview.instanceId],
        selectedInstanceId: preview.instanceId,
      },
      activeInstanceId: preview.instanceId,
    }),
  );

  const hydrate = () =>
    hydrateWorkspacePaneHost(
      target,
      scope,
      'coding-host',
      [coding],
      (candidate) =>
        admitRestoredFilePreviewPaneInstance(
          projectId,
          'demo',
          candidate,
          target,
        ),
    );
  return { target, coding, preview, state, hydrate };
}

test('host hydration keeps the active preview and its path in the session copy', () => {
  const { target, preview, state, hydrate } = previewHost();
  expect(writeFilePreviewPaneState(target, preview.stateKey, state)).toBe(true);
  const { document } = hydrate();
  expect(document?.instances).toHaveLength(2);
  expect(document?.activeInstanceId).toBe(preview.instanceId);
  const restored = document?.instances.find(
    (pane) => pane.instanceId === preview.instanceId,
  );
  expect(restored?.stateKey).toBe(preview.stateKey);
  expect(readFilePreviewPaneState(target, preview.stateKey)).toEqual(state);
});

test('host hydration discards a pre-bump document instead of salvaging known panes', () => {
  const target = storage();
  const scope = {
    kind: 'project' as const,
    projectId: 'project-uuid',
    layoutId: 'coding',
  };
  const known = parseWorkspacePaneInstance({
    version: '1.0',
    descriptorId: 'builtin:coding',
    instanceId: 'coding',
    stateKey: 'coding',
    boundContext: { projectId: scope.projectId, sourceId: 'builtin:coding' },
  })!;
  const unknown = parseWorkspacePaneInstance({
    version: '1.0',
    descriptorId: 'builtin:unknown',
    instanceId: 'unknown',
    stateKey: 'unknown',
    boundContext: { projectId: scope.projectId, sourceId: 'builtin:unknown' },
  })!;
  target.setItem(
    workspacePaneHostStorageKey(scope, 'coding-host'),
    JSON.stringify({
      version: '1.0',
      id: 'coding-host',
      scope,
      instances: [known, unknown],
      root: {
        type: 'tabs',
        id: 'root',
        instanceIds: [known.instanceId, unknown.instanceId],
        selectedInstanceId: known.instanceId,
      },
      activeInstanceId: known.instanceId,
    }),
  );

  const hydrated = hydrateWorkspacePaneHost(target, scope, 'coding-host', [
    known,
  ]);

  // A null document makes the host use its code-owned working defaults; the
  // catalog-known pane above must not be salvaged from the rejected schema.
  expect(hydrated.document).toBeNull();
  expect(hydrated.failures).toEqual([{ code: 'invalid-document' }]);
});

test.each([undefined, '../outside.ts', 'C:/outside.ts'])(
  'a missing or invalid preview path (%s) removes only that sibling during hydration',
  (path) => {
    const { target, coding, preview, state, hydrate } = previewHost();
    const key = filePreviewPaneStateStorageKey(preview.stateKey);
    if (path !== undefined)
      target.setItem(key, JSON.stringify({ ...state, path }));

    const hydrated = hydrate();
    expect(hydrated.document?.instances).toEqual([coding]);
    expect(hydrated.document?.activeInstanceId).toBe(coding.instanceId);
    expect(target.getItem(key)).toBeNull();
    expect(
      hydrated.failures.some((failure) => failure.code === 'unknown-instance'),
    ).toBe(true);
  },
);
