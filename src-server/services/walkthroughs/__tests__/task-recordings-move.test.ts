import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { TaskWalkthroughStore } from '../task-walkthrough-store.js';

const temp = trackTempDirs();
const at = '2026-12-01T00:00:00.000Z';
const access = {
  write: {
    projectId: 'id-pier',
    taskId: 'task',
    taskCreatedAt: at,
    beforeCommit: () => true,
  },
} as never;
const task = createHash('sha256')
  .update(JSON.stringify(['id-pier', 'task', at]))
  .digest('hex');

function recording(folder: string, id: string) {
  mkdirSync(join(folder, id), { recursive: true });
  writeFileSync(
    join(folder, id, 'manifest.json'),
    JSON.stringify({
      schema: 'station.walkthrough/v1',
      id,
      createdAt: at,
      title: 'Booking a visit',
      source: {
        adapter: 'browser-screencast',
        adapterVersion: '1',
        durationMs: 14200,
        commit: 'a'.repeat(40),
        recording: {
          file: 'recording.webm',
          mediaType: 'video/webm',
          byteLength: 4,
          digest: `sha256:${'b'.repeat(64)}`,
        },
      },
      capture: { platform: 'web' },
      coverage: Object.fromEntries(
        [
          'transcript',
          'frames',
          'marks',
          'elements',
          'route',
          'console',
          'network',
        ].map((kind) => [kind, 'absent']),
      ),
      events: [],
    }),
  );
}

test('recordings an earlier Station left in a Project are listed, whatever else lies there', async () => {
  const home = temp('task-recordings-');
  const old = (slug: string) =>
    join(home, 'projects', slug, 'walkthroughs', '.task-clips', task);
  recording(old('pier'), 'visit');
  // Finder puts one into every folder somebody opened.
  writeFileSync(join(home, 'projects', '.DS_Store'), '');
  // One that can't be moved: something is in its place already.
  recording(old('a-broken-one'), 'taken');
  recording(join(home, 'task-recordings', task), 'taken');
  const store = new TaskWalkthroughStore({
    homeDir: home,
    files: () => {
      throw new Error('Not needed to read');
    },
    projectSlugFor: () => undefined,
    forbiddenRoots: () => [],
  });

  const { items } = await store.list(access);

  expect(items.map(({ id }) => id)).toEqual(['taken', 'visit']);
  // It stays where it was, and isn't lost.
  expect(existsSync(join(old('a-broken-one'), 'taken'))).toBe(true);
});
