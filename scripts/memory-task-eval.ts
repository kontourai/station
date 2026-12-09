import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { MemoryReviewService } from '../src-server/knowledge-store/memory-review.js';

const conditions = ['on', 'off', 'agents-md'] as const;
type Condition = (typeof conditions)[number];

interface Task {
  id: string;
  prompt: string;
  correction: string;
  verify(workspace: string): Promise<boolean>;
}

interface ModelTurn {
  workspace: string;
  prompt: string;
  context: string | null;
}

interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

interface TaskResult extends TokenUsage {
  id: string;
  passed: boolean;
  corrections: number;
  rounds: number;
}

interface Trial {
  workspace: string;
  cleanup(): Promise<void>;
}

export async function runMemoryTaskEvaluation(input: {
  tasks: readonly Task[];
  memory: {
    review: Pick<MemoryReviewService, 'brief' | 'measurement'>;
    authority: SessionReadAuthority;
    root: KnowledgeStoreRoot;
    assertCurrent(): void;
  };
  prepare(condition: Condition): Promise<Trial>;
  turn(input: ModelTurn): Promise<TokenUsage>;
}) {
  const { authority, root, assertCurrent, review } = input.memory;
  const brief = await review.brief(authority, root, assertCurrent);
  const measurement = await review.measurement(authority, root, assertCurrent);
  const results = [];
  for (const condition of conditions) {
    const trial = await input.prepare(condition);
    try {
      const context =
        condition === 'on'
          ? brief.text
          : condition === 'agents-md'
            ? await readFile(join(trial.workspace, 'AGENTS.md'), 'utf8')
            : null;
      const tasks: TaskResult[] = [];
      for (const task of input.tasks) {
        const turn = (prompt: string) =>
          input.turn({ workspace: trial.workspace, prompt, context });
        const first = await turn(task.prompt);
        const passed = await task.verify(trial.workspace);
        const retry = passed ? null : await turn(task.correction);
        tasks.push({
          id: task.id,
          passed: passed || (await task.verify(trial.workspace)),
          corrections: retry ? 1 : 0,
          rounds: retry ? 2 : 1,
          inputTokens: first.inputTokens + (retry?.inputTokens ?? 0),
          outputTokens: first.outputTokens + (retry?.outputTokens ?? 0),
        });
      }
      results.push({
        condition,
        tasks,
        tasksPassed: tasks.filter((task) => task.passed).length,
        corrections: tasks.reduce((sum, task) => sum + task.corrections, 0),
        rounds: tasks.reduce((sum, task) => sum + task.rounds, 0),
        inputTokens: tasks.reduce((sum, task) => sum + task.inputTokens, 0),
        outputTokens: tasks.reduce((sum, task) => sum + task.outputTokens, 0),
      });
    } finally {
      await trial.cleanup();
    }
  }

  const withoutMemory = results.find(({ condition }) => condition === 'off');
  if (!withoutMemory) throw new Error('Memory-off trial is missing.');
  return {
    measurement,
    trials: results.map((result) => ({
      ...result,
      correctionsAvoided: withoutMemory.corrections - result.corrections,
    })),
  };
}

if (import.meta.main) {
  const scenarioPath = process.argv[2];
  if (!scenarioPath)
    throw new Error(
      'Usage: node scripts/memory-task-eval.ts <scenario-module>',
    );
  const scenario = await import(pathToFileURL(resolve(scenarioPath)).href);
  const result = await runMemoryTaskEvaluation(scenario.default);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
