import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { ProjectConfig } from '@kontourai/station-contracts/project';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  fitDocument,
  isPersonChatRequest,
  type LastUsedEntry,
  ProjectChatDefaultsService,
  readProjectChatWorktreeBase,
} from '../project-chat-defaults.js';

const makeTempDir = trackTempDirs();

/** The read bound the service enforces (`MAX_DOCUMENT_BYTES`), pinned. */
const READ_BOUND = 512 * 1024;

const PERSON = {
  mayBeAnAgent: false,
  automaticBackground: false,
  delegated: false,
  ownerAttributed: false,
};

test('a new jj workspace takes precedence over a cached plain folder', async () => {
  const folder = makeTempDir('station-jj-workspace-');
  const workingDirectory = join(folder, 'src');
  mkdirSync(workingDirectory);
  const project = { workingDirectory };
  expect(await readProjectChatWorktreeBase(project)).toBe('not-git');
  mkdirSync(join(folder, '.jj'));
  expect(await readProjectChatWorktreeBase(project)).toBe('jj');
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a workspace whose markers cannot be checked stays unchecked',
  async () => {
    const workingDirectory = makeTempDir('station-jj-inaccessible-');
    mkdirSync(join(workingDirectory, '.jj'));
    chmodSync(workingDirectory, 0);
    try {
      expect(await readProjectChatWorktreeBase({ workingDirectory })).toBe(
        'unchecked',
      );
    } finally {
      chmodSync(workingDirectory, 0o700);
    }
  },
);

describe('isPersonChatRequest', () => {
  test('only a person’s own interactive chat counts', () => {
    expect(isPersonChatRequest(PERSON)).toBe(true);
    expect(
      isPersonChatRequest({ ...PERSON, inboundDeviceKind: 'device' }),
    ).toBe(true);
    for (const notPerson of [
      { ...PERSON, mayBeAnAgent: true },
      { ...PERSON, inboundDeviceKind: 'delegation' as const },
      { ...PERSON, automaticBackground: true },
      { ...PERSON, delegated: true },
      { ...PERSON, ownerAttributed: true },
    ])
      expect(isPersonChatRequest(notPerson), JSON.stringify(notPerson)).toBe(
        false,
      );
  });
});

function entry(index: number, models: number): LastUsedEntry {
  const at = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  return {
    projectId: `project-${index}`,
    projectSlug: `project-${index}`,
    userId: `person-${index}-${'x'.repeat(200)}`,
    models: Array.from({ length: models }, (_, model) => ({
      agentSlug: `agent-${model}-${'a'.repeat(60)}`,
      modelId: `model-${model}-${'m'.repeat(120)}`,
      startedAt: at,
    })),
    approval: { approvalMode: 'auto', startedAt: at },
    updatedAt: at,
  };
}

describe('fitDocument', () => {
  test('prunes the oldest entries until the document fits the read bound', () => {
    // Newest first, as the writer orders them; far over the bound.
    const entries = Array.from({ length: 256 }, (_, index) =>
      entry(255 - index, 16),
    );
    expect(
      Buffer.byteLength(JSON.stringify({ version: 1, entries }, null, 2)),
    ).toBeGreaterThan(READ_BOUND);
    const fitted = fitDocument({ version: 1, entries });
    expect(
      Buffer.byteLength(`${JSON.stringify(fitted, null, 2)}\n`),
    ).toBeLessThanOrEqual(READ_BOUND);
    expect(fitted.entries.length).toBeGreaterThan(0);
    expect(fitted.entries.length).toBeLessThan(256);
    // What is kept is the newest prefix, unchanged.
    expect(fitted.entries).toEqual(entries.slice(0, fitted.entries.length));
  });

  test('leaves a document that fits untouched', () => {
    const entries = [entry(2, 2), entry(1, 2)];
    expect(fitDocument({ version: 1, entries })).toEqual({
      version: 1,
      entries,
    });
  });
});

describe('ProjectChatDefaultsService record', () => {
  test('remembers whom each person used last in a Project, also without a model', async () => {
    const project = { id: 'p1', slug: 'garden' } as ProjectConfig;
    const service = new ProjectChatDefaultsService({
      homeDir: makeTempDir('last-agent-'),
      getProject: () => project,
    });
    const last = (userId: string) =>
      service.view(project, userId, { mayGrantFullAccess: false }).lastAgent;
    expect(last('kim')).toBeUndefined();
    const start = (userId: string, agentSlug: string, second: number) =>
      service.recordStart({
        projectSlug: 'garden',
        userId,
        agentSlug,
        startedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(),
      });
    await start('kim', 'goose', 1);
    await start('kim', 'claude', 3);
    // Written late, but started earlier.
    await start('kim', 'goose', 2);
    await start('alex', 'goose', 4);
    expect([last('kim'), last('alex')]).toEqual(['claude', 'goose']);
  });

  test('many people and Agents never grow the file past what it can read back', async () => {
    const root = makeTempDir('station-chat-defaults-fit-');
    const projects = new Map<string, ProjectConfig>();
    const service = new ProjectChatDefaultsService({
      homeDir: root,
      getProject: (slug) => projects.get(slug),
    });
    // Large model ids reach the byte cap in a dozen Projects, keeping the
    // locked-write count (and the test's time under load) small.
    for (let index = 0; index < 12; index += 1) {
      const slug = `p-${index}`;
      projects.set(slug, {
        id: `id-${index}`,
        slug,
        name: slug,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      for (let model = 0; model < 16; model += 1)
        await service.recordStart({
          projectSlug: slug,
          userId: `person-${'p'.repeat(200)}`,
          agentSlug: `agent-${model}-${'a'.repeat(60)}`,
          modelId: `model-${'m'.repeat(4000)}`,
          approvalMode: 'ask',
          startedAt: new Date(
            Date.UTC(2026, 0, 1, 0, index, model),
          ).toISOString(),
        });
    }
    const path = join(root, 'project-chat-last-used.json');
    expect(statSync(path).size).toBeLessThanOrEqual(READ_BOUND);
    const written = JSON.parse(readFileSync(path, 'utf8')) as {
      entries: LastUsedEntry[];
    };
    // Pruned, not refused: older Projects were dropped to make room.
    expect(written.entries.length).toBeLessThan(12);
    // The newest Project's record survives the pruning.
    expect(written.entries[0]?.projectSlug).toBe('p-11');
    expect(
      service.lastUsed(projects.get('p-11')!, `person-${'p'.repeat(200)}`)
        .models,
    ).toHaveLength(16);
  });
});

describe('ProjectChatDefaultsService unusable records', () => {
  const setup = () => {
    const root = makeTempDir('station-chat-defaults-read-');
    const project: ProjectConfig = {
      id: 'id-1',
      slug: 'alpha',
      name: 'Alpha',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const service = new ProjectChatDefaultsService({
      homeDir: root,
      getProject: (slug) => (slug === 'alpha' ? project : undefined),
    });
    const record = () =>
      service.recordStart({
        projectSlug: 'alpha',
        userId: 'person',
        agentSlug: 'claude',
        modelId: 'haiku',
        approvalMode: 'auto',
        startedAt: '2026-01-02T00:00:00.000Z',
      });
    return { root, path: join(root, 'project-chat-last-used.json'), record };
  };
  const quarantined = (root: string) =>
    readdirSync(root).filter((name) => name.includes('.corrupt-'));

  test('a record that is not JSON is moved aside and writing starts fresh', async () => {
    const { root, path, record } = setup();
    writeFileSync(path, '{not json');
    await record();
    expect(quarantined(root)).toHaveLength(1);
    expect(JSON.parse(readFileSync(path, 'utf8')).entries).toHaveLength(1);
  });

  test('a record over the size bound is moved aside', async () => {
    const { root, path, record } = setup();
    writeFileSync(path, ' '.repeat(READ_BOUND + 1));
    await record();
    expect(quarantined(root)).toHaveLength(1);
  });

  test('a read failure that says nothing about the bytes keeps the history and fails the write', async () => {
    const { root, path, record } = setup();
    // A directory where the file belongs: the read fails (EISDIR) for a
    // reason other than the content, as EACCES or EIO would.
    mkdirSync(path);
    await expect(record()).rejects.toThrow();
    expect(quarantined(root)).toEqual([]);
    expect(statSync(path).isDirectory()).toBe(true);
  });
});
