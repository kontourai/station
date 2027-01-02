import type { WorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import { describe, expect, test } from 'vitest';
import { readPaneFence, writePaneFence } from '../../regions/pane-fence';
import { createFilePreviewPaneInstance } from '../filePreviewPaneInstance';
import {
  filePreviewPaneStateStorageKey,
  readFilePreviewPaneState,
  removeFilePreviewPaneState,
  removeUnreferencedFilePreviewPaneState,
  writeFilePreviewPaneState,
} from '../filePreviewPaneStateStorage';
import {
  persistWorkspacePaneHost,
  registerLiveWorkspacePaneHostDocument,
  removeWorkspacePaneHost,
  unregisterLiveWorkspacePaneHostDocument,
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
    values,
  };
}

function preview(index: number, projectSlug = 'demo', projectId = projectSlug) {
  const state = {
    version: '1.0' as const,
    projectSlug,
    path: `src/file-${index}.ts`,
    wrap: true,
  };
  return {
    state,
    instance: createFilePreviewPaneInstance(
      state,
      projectId,
      index.toString(16).padStart(32, '0'),
    )!,
  };
}

function hostDocument(
  id: string,
  projectId: string,
  layoutId: string,
  instances: readonly WorkspacePaneInstance[],
) {
  return {
    version: '1.1' as const,
    id,
    scope: { kind: 'project' as const, projectId, layoutId },
    instances: [...instances],
    activeInstanceId: instances[0]!.instanceId,
    root: {
      type: 'tabs' as const,
      id: 'root',
      instanceIds: instances.map((instance) => instance.instanceId),
      selectedInstanceId: instances[0]!.instanceId,
    },
  };
}

describe('File Preview pane state storage', () => {
  test('round-trips only strict, data-only state', () => {
    const target = storage();
    expect(
      writeFilePreviewPaneState(target, 'file-preview:a', {
        version: '1.0',
        projectSlug: 'demo',
        path: 'src/main.ts',
        wrap: true,
      }),
    ).toBe(true);
    expect(readFilePreviewPaneState(target, 'file-preview:a')).toMatchObject({
      path: 'src/main.ts',
      wrap: true,
    });
    expect(removeFilePreviewPaneState(target, 'file-preview:a')).toBe(true);
    expect(readFilePreviewPaneState(target, 'file-preview:a')).toBeNull();
  });

  test('discards only a corrupt state entry', () => {
    const target = storage();
    target.values.set(
      filePreviewPaneStateStorageKey('file-preview:bad'),
      '{"path":"../../no"}',
    );
    target.values.set(
      filePreviewPaneStateStorageKey('file-preview:good'),
      JSON.stringify({
        version: '1.0',
        projectSlug: 'demo',
        path: 'src/main.ts',
        wrap: true,
      }),
    );
    expect(readFilePreviewPaneState(target, 'file-preview:bad')).toBeNull();
    expect(readFilePreviewPaneState(target, 'file-preview:good')?.path).toBe(
      'src/main.ts',
    );
  });

  test('reclaims corrupt and interrupted valid orphans when they poison the cap', () => {
    const target = storage();
    for (let index = 1; index <= 23; index += 1) {
      const entry = preview(index);
      target.values.set(
        filePreviewPaneStateStorageKey(entry.instance.stateKey),
        JSON.stringify(entry.state),
      );
      // A related occurrence's Station fence lives and goes with its state.
      writePaneFence(target, entry.instance.stateKey, 'station-a');
    }
    const corrupt = `file-preview:${'f'.repeat(32)}`;
    target.values.set(filePreviewPaneStateStorageKey(corrupt), '{corrupt');
    writePaneFence(target, corrupt, 'station-a');
    const next = preview(25);
    expect(
      writeFilePreviewPaneState(target, next.instance.stateKey, next.state),
    ).toBe(true);
    expect(readFilePreviewPaneState(target, next.instance.stateKey)).toEqual(
      next.state,
    );
    expect(
      [...target.values.keys()].filter((key) =>
        key.startsWith('station:file-preview-pane-state:v1:'),
      ),
    ).toHaveLength(1);
    expect(
      [...target.values.keys()].filter((key) =>
        key.startsWith('station:pane-fence:v1:'),
      ),
    ).toEqual([]);
  });

  test('a state that cannot be removed keeps its fence, explicitly or when the cap is reclaimed', () => {
    const target = storage();
    const stuck = preview(1);
    const stuckKey = filePreviewPaneStateStorageKey(stuck.instance.stateKey);
    target.values.set(stuckKey, JSON.stringify(stuck.state));
    writePaneFence(target, stuck.instance.stateKey, 'station-a');
    // Delegating, not spread: `length` must stay live for the reclaim to
    // see every record.
    const failing = {
      getItem: target.getItem,
      setItem: target.setItem,
      key: target.key,
      get length() {
        return target.length;
      },
      removeItem: (key: string) => {
        if (key === stuckKey) throw new Error('storage refused');
        return target.removeItem(key);
      },
    };
    expect(removeFilePreviewPaneState(failing, stuck.instance.stateKey)).toBe(
      false,
    );
    expect(readPaneFence(failing, stuck.instance.stateKey)).toEqual({
      status: 'fenced',
      stationId: 'station-a',
    });
    // An unreferenced orphan the cap reclaims, whose removal also fails.
    for (let index = 2; index <= 24; index += 1) {
      const entry = preview(index);
      target.values.set(
        filePreviewPaneStateStorageKey(entry.instance.stateKey),
        JSON.stringify(entry.state),
      );
      writePaneFence(target, entry.instance.stateKey, 'station-a');
    }
    const next = preview(30);
    expect(
      writeFilePreviewPaneState(failing, next.instance.stateKey, next.state),
    ).toBe(true);
    // The reclaim ran: every other orphan, and its fence, is gone.
    expect(
      [...target.values.keys()].filter((key) =>
        key.startsWith('station:pane-fence:v1:'),
      ),
    ).toEqual([
      `station:pane-fence:v1:${encodeURIComponent(stuck.instance.stateKey)}`,
    ]);
    expect(target.values.has(stuckKey)).toBe(true);
    expect(readPaneFence(failing, stuck.instance.stateKey).status).toBe(
      'fenced',
    );
  });

  test('preserves references owned by persisted and live hosts in other layouts and projects', () => {
    const target = storage();
    const persisted = preview(1, 'other-project', 'other-uuid');
    const live = preview(2, 'demo', 'demo-uuid');
    for (let index = 1; index <= 24; index += 1) {
      const entry =
        index === 1 ? persisted : index === 2 ? live : preview(index);
      target.values.set(
        filePreviewPaneStateStorageKey(entry.instance.stateKey),
        JSON.stringify(entry.state),
      );
    }
    expect(
      persistWorkspacePaneHost(
        target,
        hostDocument('persisted-host', 'other-uuid', 'review', [
          {
            ...persisted.instance,
            boundContext: {
              ...persisted.instance.boundContext,
              layoutId: 'review',
            },
          },
        ]),
      ),
    ).toBe(true);
    const liveOwner = Symbol('live-test-host');
    expect(
      registerLiveWorkspacePaneHostDocument(
        target,
        liveOwner,
        hostDocument('live-host', 'demo-uuid', 'coding', [live.instance]),
      ),
    ).toBe(true);

    const next = preview(25);
    expect(
      writeFilePreviewPaneState(target, next.instance.stateKey, next.state),
    ).toBe(true);
    expect(
      readFilePreviewPaneState(target, persisted.instance.stateKey),
    ).toEqual(persisted.state);
    expect(readFilePreviewPaneState(target, live.instance.stateKey)).toEqual(
      live.state,
    );
    unregisterLiveWorkspacePaneHostDocument(target, liveOwner);
  });

  test('a host for a different Project cannot keep an orphan by matching its slug', () => {
    const target = storage();
    const entry = preview(1, 'demo', 'demo');
    const key = entry.instance.stateKey;
    expect(writeFilePreviewPaneState(target, key, entry.state)).toBe(true);
    const unrelated = hostDocument('unrelated', 'other-uuid', 'review', [
      entry.instance,
    ]);
    expect(persistWorkspacePaneHost(target, unrelated)).toBe(true);
    expect(removeUnreferencedFilePreviewPaneState(target, key)).toBe(true);
  });

  test('a stale host filed under another Project cannot retain the preview', () => {
    const target = storage();
    const entry = preview(1, 'demo', 'project-uuid');
    const key = entry.instance.stateKey;
    expect(writeFilePreviewPaneState(target, key, entry.state)).toBe(true);
    const stale = hostDocument('review', 'project-uuid', 'coding', [
      entry.instance,
    ]);
    target.setItem(
      workspacePaneHostStorageKey(
        { ...stale.scope, projectId: 'another' },
        stale.id,
      ),
      JSON.stringify(stale),
    );
    expect(removeUnreferencedFilePreviewPaneState(target, key)).toBe(true);
    expect(readFilePreviewPaneState(target, key)).toBeNull();
  });

  test('an ambient dock keeps its preview until its own reference is gone', () => {
    const target = storage();
    const entry = preview(1, 'demo', 'project-uuid');
    const key = entry.instance.stateKey;
    expect(writeFilePreviewPaneState(target, key, entry.state)).toBe(true);
    const dock = {
      ...hostDocument('chat-dock', 'project-uuid', 'coding', [entry.instance]),
      scope: { kind: 'ambient' as const },
    };
    expect(persistWorkspacePaneHost(target, dock)).toBe(true);
    expect(removeUnreferencedFilePreviewPaneState(target, key)).toBe(false);
    expect(readFilePreviewPaneState(target, key)).toEqual(entry.state);
    expect(removeWorkspacePaneHost(target, dock.scope, dock.id)).toBe(true);
    expect(removeUnreferencedFilePreviewPaneState(target, key)).toBe(true);
  });

  test('explicit removal preserves state still referenced by another persisted layout', () => {
    const target = storage();
    const shared = preview(1, 'demo');
    expect(
      writeFilePreviewPaneState(target, shared.instance.stateKey, shared.state),
    ).toBe(true);
    const otherLayout = hostDocument('other-layout-host', 'demo', 'review', [
      shared.instance,
    ]);
    expect(persistWorkspacePaneHost(target, otherLayout)).toBe(true);
    expect(
      removeUnreferencedFilePreviewPaneState(target, shared.instance.stateKey),
    ).toBe(false);
    expect(readFilePreviewPaneState(target, shared.instance.stateKey)).toEqual(
      shared.state,
    );

    expect(
      removeWorkspacePaneHost(target, otherLayout.scope, otherLayout.id),
    ).toBe(true);
    expect(
      removeUnreferencedFilePreviewPaneState(target, shared.instance.stateKey),
    ).toBe(true);
  });
});
