import { cp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  claim,
  seedConfirmedMemory,
} from '../../src-server/knowledge-store/__tests__/memory-claim-fixtures.js';
import { runMemoryTaskEvaluation } from '../memory-task-eval.js';

const makeTempDir = trackTempDirs();
const fixture = join(import.meta.dirname, 'fixtures', 'memory-task-eval');

afterEach(() => vi.unstubAllEnvs());

test('scores two workspace tasks across isolated memory, no-memory and repo-note trials', async () => {
  const tasks = [
    {
      id: 'port',
      prompt: 'Update the listen port.',
      correction: 'Use 4181.',
      file: 'port.txt',
      expected: '4181',
    },
    {
      id: 'target',
      prompt: 'Select the release target.',
      correction: 'Use canary.',
      file: 'target.txt',
      expected: 'canary',
    },
  ];
  const home = makeTempDir('station-memory-eval-root-');
  vi.stubEnv('STATION_HOME', home);
  const memory = await seedConfirmedMemory(
    home,
    tasks.map((task) =>
      claim({
        subject: 'Fixture service',
        property: task.id,
        value: task.expected,
        excerpt: task.correction,
      }),
    ),
  );
  const report = await runMemoryTaskEvaluation({
    tasks: tasks.map((task) => ({
      ...task,
      async verify(workspace) {
        return (
          (await readFile(join(workspace, task.file), 'utf8')).trim() ===
          task.expected
        );
      },
    })),
    memory,
    async prepare(condition) {
      const workspace = makeTempDir(`memory-eval-${condition}-`);
      await cp(join(fixture, 'repo'), workspace, { recursive: true });
      if (condition === 'agents-md')
        await cp(
          join(fixture, 'agents-notes.md'),
          join(workspace, 'AGENTS.md'),
        );
      return { workspace, cleanup: async () => {} };
    },
    async turn({ workspace, prompt, context }) {
      if (prompt === tasks[0].prompt || prompt === tasks[0].correction) {
        const informed = `${prompt} ${context ?? ''}`.includes('4181');
        await writeFile(
          join(workspace, 'port.txt'),
          informed ? '4181' : '3000',
        );
      } else if (prompt === tasks[1].prompt || prompt === tasks[1].correction) {
        const informed = `${prompt} ${context ?? ''}`.includes('canary');
        await writeFile(
          join(workspace, 'target.txt'),
          informed ? 'canary' : 'stable',
        );
      } else {
        throw new Error('Unexpected task prompt');
      }
      return { inputTokens: context ? 12 : 6, outputTokens: 2 };
    },
  });

  expect(report.measurement).toMatchObject({
    schema: 'station.memory-measurement/1',
    claimsProposed: 2,
    uncontested: 2,
    reviewer: { annotated: 2 },
  });
  expect(report.measurement.lineages.map((lineage) => lineage.outcome)).toEqual(
    ['accept', 'accept'],
  );
  expect(report.trials.map(({ tasks: _tasks, ...metrics }) => metrics)).toEqual(
    [
      {
        condition: 'on',
        tasksPassed: 2,
        corrections: 0,
        rounds: 2,
        inputTokens: 24,
        outputTokens: 4,
        correctionsAvoided: 2,
      },
      {
        condition: 'off',
        tasksPassed: 2,
        corrections: 2,
        rounds: 4,
        inputTokens: 24,
        outputTokens: 8,
        correctionsAvoided: 0,
      },
      {
        condition: 'agents-md',
        tasksPassed: 2,
        corrections: 1,
        rounds: 3,
        inputTokens: 36,
        outputTokens: 6,
        correctionsAvoided: 1,
      },
    ],
  );
});
