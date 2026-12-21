/**
 * #4992 / #5050: the per-build chat folder classifier must give exactly the
 * answers `isStationChatFolder` gives, including through symbolic links,
 * while walking the scratch roots once and each distinct cwd once.
 */
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { canonicalPathThroughExistingAncestor } from '../../../utils/path-containment.js';
import {
  isStationChatFolder,
  stationChatFolderClassifier,
} from '../no-project-chat-folder.js';

vi.mock('../../../utils/path-containment.js', async (load) => {
  const actual =
    await load<typeof import('../../../utils/path-containment.js')>();
  return {
    ...actual,
    canonicalPathThroughExistingAncestor: vi.fn(
      actual.canonicalPathThroughExistingAncestor,
    ),
  };
});

const makeTempDir = trackTempDirs();

describe.skipIf(process.platform === 'win32')(
  'stationChatFolderClassifier',
  () => {
    function fixture() {
      const base = makeTempDir('station-chat-folder-classifier-');
      const home = join(base, 'home');
      const scratch = join(home, 'scratch');
      const outside = join(base, 'outside');
      mkdirSync(join(scratch, 'chat-a'), { recursive: true });
      mkdirSync(join(outside, 'project'), { recursive: true });
      // A link from outside into scratch is a scratch folder; a link from
      // inside scratch to outside is not.
      symlinkSync(join(scratch, 'chat-a'), join(outside, 'into-scratch'));
      symlinkSync(join(outside, 'project'), join(scratch, 'escape'));
      const cases: Array<[string, boolean]> = [
        [join(scratch, 'chat-a'), true],
        [join(scratch, 'not-created-yet'), true],
        [join(outside, 'into-scratch'), true],
        [join(scratch, 'escape'), false],
        [scratch, false],
        [join(outside, 'project'), false],
        [
          join(home, 'runtime', 'codex-workspaces', 'session', 'a'.repeat(64)),
          true,
        ],
        ['relative/scratch/chat', false],
      ];
      return { home, cases };
    }

    test('answers exactly as isStationChatFolder for scratch, links, roots and managed workspaces', () => {
      const { home, cases } = fixture();
      const classify = stationChatFolderClassifier(home);
      for (const [cwd, expected] of cases) {
        expect(isStationChatFolder(cwd, home), cwd).toBe(expected);
        expect(classify(cwd), cwd).toBe(expected);
      }
    });

    test('walks the scratch root once and each distinct cwd once, however many rows repeat it', () => {
      const { home, cases } = fixture();
      const walk = vi.mocked(canonicalPathThroughExistingAncestor);
      walk.mockClear();
      const classify = stationChatFolderClassifier(home);
      for (let row = 0; row < 5; row += 1)
        for (const [cwd] of cases) classify(cwd);
      // The managed workspace is lexical and the relative path is refused
      // before any walk; the other six cwds and the one root are walked once.
      expect(walk.mock.calls.map(([path]) => path).sort()).toEqual(
        [
          home,
          ...cases
            .map(([cwd]) => cwd)
            .filter(
              (cwd) => cwd.startsWith('/') && !cwd.includes('codex-workspaces'),
            ),
        ].sort(),
      );
      walk.mockClear();
      // The per-row check walks the roots again on every call.
      for (const [cwd] of cases.slice(0, 2)) isStationChatFolder(cwd, home);
      expect(walk.mock.calls.length).toBeGreaterThan(2);
    });

    test('answers belong to one build: a new classifier sees a link created after an earlier answer', () => {
      const { home } = fixture();
      const cwd = join(home, '..', 'outside', 'later-link');
      const earlier = stationChatFolderClassifier(home);
      expect(earlier(cwd)).toBe(false);
      symlinkSync(join(home, 'scratch', 'chat-a'), cwd);
      // The earlier build keeps the answer it observed; a new build does not.
      expect(earlier(cwd)).toBe(false);
      expect(stationChatFolderClassifier(home)(cwd)).toBe(true);
      expect(isStationChatFolder(cwd, home)).toBe(true);
    });
  },
);
