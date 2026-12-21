/**
 * #4992 / #5050: the per-build chat folder classifier must give exactly the
 * answers `isStationChatFolder` gives, including through symbolic links,
 * while walking the scratch roots once and each distinct cwd once.
 */
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { canonicalPathThroughExistingAncestor } from '../../../utils/path-containment.js';
import { stationChatWorkspaceRoot } from '../../infra/managed-engine-workspace.js';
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

vi.mock('../../infra/managed-engine-workspace.js', async (load) => {
  const actual =
    await load<typeof import('../../infra/managed-engine-workspace.js')>();
  return {
    ...actual,
    stationChatWorkspaceRoot: vi.fn(actual.stationChatWorkspaceRoot),
  };
});

const actualPaths = await vi.importActual<
  typeof import('../../../utils/path-containment.js')
>('../../../utils/path-containment.js');
const actualWorkspace = await vi.importActual<
  typeof import('../../infra/managed-engine-workspace.js')
>('../../infra/managed-engine-workspace.js');
const makeTempDir = trackTempDirs();
afterEach(() => {
  vi.mocked(stationChatWorkspaceRoot).mockImplementation(
    actualWorkspace.stationChatWorkspaceRoot,
  );
  vi.mocked(canonicalPathThroughExistingAncestor).mockImplementation(
    actualPaths.canonicalPathThroughExistingAncestor,
  );
});

// Windows keeps chat workspaces outside the home: two scratch roots, the
// workspace root first. Simulated here so every platform runs it.
describe('separate scratch roots', () => {
  function separateRoots() {
    const base = makeTempDir('station-chat-folder-roots-');
    const home = join(base, 'home');
    const workspaces = join(base, 'workspaces');
    mkdirSync(join(home, 'scratch', 'legacy-chat'), { recursive: true });
    mkdirSync(join(workspaces, 'scratch', 'chat'), { recursive: true });
    mkdirSync(join(base, 'outside'), { recursive: true });
    vi.mocked(stationChatWorkspaceRoot).mockImplementation(() => workspaces);
    const cwds = {
      workspace: join(workspaces, 'scratch', 'chat'),
      legacy: join(home, 'scratch', 'legacy-chat'),
      outside: join(base, 'outside'),
    };
    return { home, workspaces, cwds };
  }
  const failWalk = (failing: string) => {
    vi.mocked(canonicalPathThroughExistingAncestor).mockImplementation(
      (path) => {
        if (path === failing) throw new Error('cannot canonicalize');
        return actualPaths.canonicalPathThroughExistingAncestor(path);
      },
    );
  };
  const answers = (home: string, cwds: Record<string, string>) => {
    const classify = stationChatFolderClassifier(home);
    return Object.fromEntries(
      Object.entries(cwds).map(([name, cwd]) => {
        const single = isStationChatFolder(cwd, home);
        expect(classify(cwd), name).toBe(single);
        return [name, single];
      }),
    );
  };

  test('recognizes scratch under either root', () => {
    const { home, cwds } = separateRoots();
    expect(answers(home, cwds)).toEqual({
      workspace: true,
      legacy: true,
      outside: false,
    });
  });

  test('a match under the first root stands when the legacy root cannot be canonicalized', () => {
    const { home, cwds } = separateRoots();
    failWalk(home);
    expect(answers(home, cwds)).toEqual({
      workspace: true,
      legacy: false,
      outside: false,
    });
  });

  test('a first root that cannot be canonicalized refuses every folder', () => {
    const { home, workspaces, cwds } = separateRoots();
    failWalk(workspaces);
    expect(answers(home, cwds)).toEqual({
      workspace: false,
      legacy: false,
      outside: false,
    });
  });

  test('the legacy root is walked only for a folder outside the first root', () => {
    const { home, workspaces, cwds } = separateRoots();
    const walk = vi.mocked(canonicalPathThroughExistingAncestor);
    walk.mockClear();
    const classify = stationChatFolderClassifier(home);
    expect(classify(cwds.workspace)).toBe(true);
    expect(walk.mock.calls.map(([path]) => path)).toEqual([
      cwds.workspace,
      workspaces,
    ]);
    expect(classify(cwds.legacy)).toBe(true);
    expect(classify(cwds.outside)).toBe(false);
    expect(walk.mock.calls.map(([path]) => path)).toEqual([
      cwds.workspace,
      workspaces,
      cwds.legacy,
      home,
      cwds.outside,
    ]);
  });
});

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
