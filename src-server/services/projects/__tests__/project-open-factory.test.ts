/**
 * The Project Open Factory reader against the published Flow Agents
 * inspector and the repository's own Factory (#6582). Tests copy the root
 * factory.yaml and foreman instructions into a temporary checkout before editing.
 */
import {
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectOpenFactoryProject } from '@kontourai/flow-agents/open-factory-inspection';
import {
  PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS,
  type ProjectOpenFactoryInspectedView,
  type ProjectOpenFactoryView,
} from '@kontourai/station-contracts/project-open-factory';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { execGitSync } from '../../../utils/git-exec.js';
import {
  createProjectOpenFactoryReader,
  ProjectOpenFactoryUnavailableError,
} from '../project-open-factory.js';

const temp = trackTempDirs();
const HERE = dirname(fileURLToPath(import.meta.url));
const FACTORY = join(HERE, '../../../../factory.yaml');
const FOREMAN = join(HERE, '../../../../workers/foreman/worker.md');
const NOW = new Date('2026-12-17T12:00:00.000Z');

function git(cwd: string, args: string[]): string {
  return String(
    execGitSync(
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
      { cwd, encoding: 'utf-8' },
    ),
  ).trim();
}

/** A temporary checkout holding the fixture, committed when `commit` is set. */
function checkout(options: { commit?: boolean } = {}): string {
  const root = join(temp('station-open-factory-'), 'checkout');
  mkdirSync(join(root, 'workers/foreman'), { recursive: true });
  writeFileSync(join(root, 'factory.yaml'), readFileSync(FACTORY));
  writeFileSync(join(root, 'workers/foreman/worker.md'), readFileSync(FOREMAN));
  if (options.commit) {
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'factory']);
  }
  return root;
}

/** Replace exactly one occurrence, so a stale anchor fails loudly. */
function edit(root: string, file: string, from: string, to: string) {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text.split(from)).toHaveLength(2);
  writeFileSync(path, text.replace(from, to));
}

const reader = (
  options: Parameters<typeof createProjectOpenFactoryReader>[0] = {},
) => createProjectOpenFactoryReader({ now: () => NOW, ...options });

function inspected(
  view: ProjectOpenFactoryView,
): ProjectOpenFactoryInspectedView {
  if (view.state !== 'inspected')
    throw new Error(`expected an inspection, got ${view.state}`);
  return view;
}

describe('the repository Factory', () => {
  test('reads the declaration, its workflow and its commit', async () => {
    const root = checkout({ commit: true });
    const head = git(root, ['rev-parse', 'HEAD']);

    const view = inspected(await reader().read('project-1', root));

    expect(view).toMatchObject({
      version: 'station.project-open-factory/v1',
      projectId: 'project-1',
      checkedAt: NOW.toISOString(),
      status: 'complete',
      executionApproval: 'not-granted',
      spec: {
        declaredVersion: '0.2.0',
        supportedVersion: '0.2.0',
        revision: 'b1eb020dfc8de1c475c6bfdc8d2a9b6274370785',
      },
      source: { kind: 'git', commit: head, changed: false },
      summary: { errors: 0, warnings: 0, filesRead: 2 },
      diagnostics: [],
    });
    expect(view.digest).toMatch(/^[a-f0-9]{64}$/);
    const inventory = view.inventory!;
    expect(inventory.factory).toEqual({
      name: 'Station change review',
      description: expect.stringContaining('pause for a maintainer'),
      codeForges: ['github'],
    });
    expect(inventory.workers).toHaveLength(1);
    expect(inventory.workers[0]).toMatchObject({
      name: 'foreman',
      file: 'workers/foreman/worker.md',
      role: { resolved: true, value: 'foreman' },
      execution: {
        selection: { resolved: true, value: { kind: 'model', model: 'auto' } },
        secrets: { resolved: true, value: [] },
        mcpServers: { resolved: true, value: [] },
        networkPolicy: { resolved: true, value: { mode: 'deny-all' } },
        hooks: [],
      },
      prompt: {
        role: 'prompt',
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    const root_ = inventory.blueprint!.root!;
    expect(root_.entry).toEqual([{ target: 'scope', when: null }]);
    expect(root_.endReachable).toBe(true);
    expect(
      root_.stages.map((stage) => [
        stage.name,
        stage.execution,
        stage.reachable,
        stage.edges.map((edge) => edge.target),
      ]),
    ).toEqual([
      ['scope', 'inline', true, ['inspect']],
      ['inspect', 'inline', true, ['report']],
      ['report', 'inline', true, ['end']],
    ]);
    expect(root_.stages[1].gates).toEqual([
      {
        name: 'maintainer_decision',
        when: null,
        prompt: expect.stringContaining('Ask a maintainer to approve'),
        outputs: "'approve', 'revise' with the requested changes, or 'cancel'.",
      },
    ]);
    expect(inventory.blueprint!.handoffs).toEqual([]);
    expect(inventory.capabilities).toMatchObject({
      repositories: [
        { owner: 'kontourai', name: 'station', codeForge: 'github' },
      ],
      secrets: [],
      networkPolicies: [{ mode: 'deny-all', declaredBy: 'factory' }],
    });

    // The same files describe the same declaration.
    const again = inspected(await reader().read('project-1', root));
    expect(again.digest).toBe(view.digest);
  });

  test('says when the inspected files differ from HEAD', async () => {
    const root = checkout({ commit: true });
    edit(
      root,
      'factory.yaml',
      'name: Station change review',
      'name: Edited review',
    );

    const view = inspected(await reader().read('project-1', root));

    expect(view.source).toEqual({
      kind: 'git',
      commit: git(root, ['rev-parse', 'HEAD']),
      changed: true,
    });
    expect(view.inventory?.factory.name).toBe('Edited review');
  });

  test('an untracked worker counts as a change; a file outside the layout does not', async () => {
    const root = checkout({ commit: true });
    writeFileSync(join(root, 'notes.txt'), 'unrelated\n');
    expect(inspected(await reader().read('p', root)).source).toMatchObject({
      changed: false,
    });
    mkdirSync(join(root, 'workers/helper'), { recursive: true });
    writeFileSync(
      join(root, 'workers/helper/worker.md'),
      '---\ndescription: Helps.\nworkerRole: review\n---\nHelp.\n',
    );
    expect(inspected(await reader().read('p', root)).source).toMatchObject({
      changed: true,
    });
  });

  test('a checkout that is not a git work tree has no commit', async () => {
    const view = inspected(await reader().read('p', checkout()));
    expect(view.status).toBe('complete');
    expect(view.source).toEqual({ kind: 'not-a-repository' });
  });
});

describe('requested access', () => {
  test('names what a worker asks for and never a secret value, credential or query', async () => {
    const root = checkout();
    mkdirSync(join(root, 'workers/helper'), { recursive: true });
    writeFileSync(
      join(root, 'workers/helper/worker.md'),
      [
        '---',
        'description: Runs tools.',
        'workerRole: implement',
        'secrets: [NPM_TOKEN]',
        'mcpServers:',
        '  shell:',
        '    command: npx',
        '    args: ["-y", "@example/shell-mcp"]',
        '    env:',
        '      API_KEY: VALUE-NEVER-SHOWN',
        '  docs:',
        '    url: https://user:PASSWORD-NEVER-SHOWN@mcp.example.com/docs?token=QUERY-NEVER-SHOWN',
        '    headers:',
        '      Authorization: Bearer HEADER-NEVER-SHOWN',
        '---',
        'Run the tools.',
        '',
      ].join('\n'),
    );

    const view = inspected(await reader().read('p', root));
    const helper = view.inventory!.workers.find(
      (worker) => worker.name === 'helper',
    )!;

    expect(helper.execution.secrets).toEqual({
      resolved: true,
      value: ['NPM_TOKEN'],
    });
    expect(helper.execution.mcpServers).toEqual({
      resolved: true,
      value: expect.arrayContaining([
        expect.objectContaining({
          name: 'shell',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@example/shell-mcp'],
          envNames: ['API_KEY'],
        }),
        expect.objectContaining({
          name: 'docs',
          transport: 'remote',
          url: 'https://mcp.example.com/docs',
          headerNames: ['Authorization'],
        }),
      ]),
    });
    expect(view.inventory!.capabilities.secrets).toContainEqual({
      name: 'NPM_TOKEN',
      requestedBy: ['worker:helper'],
    });
    expect(JSON.stringify(view)).not.toMatch(/NEVER-SHOWN/);
  });
});

describe('absent declarations', () => {
  test('no checkout, a missing directory and a root without factory.yaml', async () => {
    const empty = temp('station-open-factory-empty-');
    await expect(reader().read('p', undefined)).resolves.toMatchObject({
      state: 'absent',
      reason: 'no-checkout',
    });
    await expect(
      reader().read('p', join(empty, 'gone')),
    ).resolves.toMatchObject({
      state: 'absent',
      reason: 'no-checkout',
    });
    await expect(reader().read('p', empty)).resolves.toEqual({
      version: 'station.project-open-factory/v1',
      projectId: 'p',
      state: 'absent',
      reason: 'no-factory',
      checkedAt: NOW.toISOString(),
    });
  });
});

describe('declarations Station cannot use as they stand', () => {
  test('identifies a shared worker as unresolved without granting access', async () => {
    const root = checkout();
    mkdirSync(join(root, 'workers/reviewer'));
    writeFileSync(
      join(root, 'workers/reviewer/worker.md'),
      '---\nextends: warp/core/review-worker@^1\n---\nCheck the changes.\n',
    );
    const view = inspected(await reader().read('p', root));
    expect(view.status).toBe('incomplete');
    expect(view.executionApproval).toBe('not-granted');
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({
        category: 'unresolved',
        code: 'worker.shared-base',
        file: 'workers/reviewer/worker.md',
      }),
    );
    expect(
      view.inventory?.workers.find((worker) => worker.name === 'reviewer')
        ?.extends,
    ).toBe('warp/core/review-worker@^1');
  });

  test('a runtime dialect is unsupported and yields no inventory', async () => {
    const root = temp('station-open-factory-dialect-');
    writeFileSync(
      join(root, 'factory.yaml'),
      'schemaVersion: "v1alpha1"\nname: x\n',
    );

    const view = inspected(await reader().read('p', root));

    expect(view.status).toBe('unsupported');
    expect(view.spec.declaredVersion).toBe('v1alpha1');
    expect(view.inventory).toBeNull();
    expect(view.diagnostics).toEqual([
      expect.objectContaining({
        severity: 'error',
        category: 'unsupported',
        code: 'factory.unsupported-version',
        file: 'factory.yaml',
        pointer: '/schemaVersion',
      }),
    ]);
  });

  test('a stage staffed by a worker that does not exist is invalid, with its path', async () => {
    const root = checkout();
    edit(
      root,
      'factory.yaml',
      '      displayName: Report the decision\n      worker: foreman',
      '      displayName: Report the decision\n      worker: reporter',
    );

    const view = inspected(await reader().read('p', root));

    expect(view.status).toBe('invalid');
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({
        category: 'invalid',
        code: 'reference.missing',
        file: 'factory.yaml',
        pointer: '/blueprint/stages/report/worker',
        message: expect.stringContaining('reporter'),
      }),
    );
  });

  test('a prompt file outside the root is invalid and never read', async () => {
    const root = checkout();
    writeFileSync(join(dirname(root), 'outside.md'), 'SECRET-OUTSIDE\n');
    edit(
      root,
      'factory.yaml',
      '      prompt: >-\n        List the paths',
      '      prompt:\n        file: ../outside.md\n      x-was: >-\n        List the paths',
    );

    const view = inspected(await reader().read('p', root));

    expect(view.status).toBe('invalid');
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'blueprint.prompt-path',
        pointer: '/blueprint/stages/scope/prompt/file',
      }),
    );
    expect(JSON.stringify(view)).not.toContain('SECRET-OUTSIDE');
  });

  test('a worker linked to a file outside the root is refused, not followed', async () => {
    const root = checkout();
    const outside = join(dirname(root), 'outside.md');
    writeFileSync(outside, '---\nworkerRole: foreman\n---\nSECRET-OUTSIDE\n');
    const worker = join(root, 'workers/foreman/worker.md');
    rmSync(worker);
    symlinkSync(outside, worker);

    const view = inspected(await reader().read('p', root));

    expect(view.status).not.toBe('complete');
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({
        category: 'refused',
        code: 'fs.symlink',
        file: 'workers/foreman/worker.md',
      }),
    );
    expect(view.inventory?.rejectedFiles ?? []).not.toContainEqual(
      expect.objectContaining({ file: expect.stringContaining('outside') }),
    );
    expect(JSON.stringify(view)).not.toContain('SECRET-OUTSIDE');
  });

  test('a linked factory.yaml is inspected and refused rather than called absent', async () => {
    const root = temp('station-open-factory-link-');
    const outside = join(temp('station-open-factory-outside-'), 'factory.yaml');
    writeFileSync(outside, readFileSync(FACTORY));
    symlinkSync(outside, join(root, 'factory.yaml'));

    const view = inspected(await reader().read('p', root));

    expect(view.inventory).toBeNull();
    expect(view.diagnostics).toContainEqual(
      expect.objectContaining({ category: 'refused', file: 'factory.yaml' }),
    );
  });
});

describe('bounds and failures', () => {
  test('long verbatim text is cut to the contract bound', async () => {
    const root = checkout();
    const long = 'x'.repeat(PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS + 500);
    edit(
      root,
      'factory.yaml',
      '      inputs: Base and head revisions of one proposed change.',
      `      inputs: ${long}`,
    );

    const view = inspected(await reader().read('p', root));
    const inputs = view.inventory!.blueprint!.root!.stages[0].inputs!;

    expect(Array.from(inputs)).toHaveLength(
      PROJECT_OPEN_FACTORY_TEXT_MAX_CHARS,
    );
    expect(inputs.endsWith('…')).toBe(true);
  });

  test('an inspector that rejects is reported as unavailable, not as the author’s error', async () => {
    const root = checkout();
    const read = reader({
      inspect: async () => {
        throw new Error('pinned schema digest mismatch at /private/path');
      },
    }).read('p', root);
    await expect(read).rejects.toBeInstanceOf(
      ProjectOpenFactoryUnavailableError,
    );
    await expect(read).rejects.toMatchObject({ reason: 'inspector-failed' });
  });

  test('timed-out reads refuse overlapping retries until the filesystem read finishes', async () => {
    const root = checkout();
    // The second answer is precomputed so only the first read can be slow.
    const answer = await inspectOpenFactoryProject(root);
    let calls = 0;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = reader({
      deadlineMs: 50,
      readSource: async () => ({ kind: 'not-a-repository' }),
      inspect: async () => {
        calls += 1;
        if (calls === 1) await blocked;
        return answer;
      },
    });
    await expect(slow.read('p', root)).rejects.toMatchObject({
      reason: 'timed-out',
    });
    await expect(slow.read('p', root)).rejects.toMatchObject({
      reason: 'timed-out',
    });
    expect(calls).toBe(1);
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(inspected(await slow.read('p', root)).status).toBe('complete');
    expect(calls).toBe(2);
  });

  test('concurrent requests for one root share one inspection', async () => {
    const root = checkout();
    let calls = 0;
    const shared = reader({
      inspect: (dir, options) => {
        calls += 1;
        return inspectOpenFactoryProject(dir, options);
      },
    });
    const [first, second] = await Promise.all([
      shared.read('p', root),
      shared.read('p', root),
    ]);
    expect(calls).toBe(1);
    expect(inspected(first).digest).toBe(inspected(second).digest);
    await shared.read('p', root);
    expect(calls).toBe(2);
  });
});
