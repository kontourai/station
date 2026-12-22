import { describe, expect, test } from 'vitest';
import {
  isTaskBenchmarkRefusalCode,
  isTaskBenchmarkSlug,
  OPEN_FACTORY_SHORTHAND_REPO_REF,
  TASK_BENCHMARK_LIMITS,
  taskBenchmarkSlugFrom,
} from '../task-benchmark.js';

describe('Task benchmark contract', () => {
  test('suggests a bounded lowercase slug and falls back when nothing usable remains', () => {
    expect(taskBenchmarkSlugFrom('Fix duplicate charge!', 'task')).toBe(
      'fix-duplicate-charge',
    );
    expect(taskBenchmarkSlugFrom('Ünïcode  —  title', 'task')).toBe(
      'unicode-title',
    );
    expect(taskBenchmarkSlugFrom('—', 'task')).toBe('task');
    const long = taskBenchmarkSlugFrom(`${'a'.repeat(63)} b`, 'task');
    expect(long.length).toBeLessThanOrEqual(TASK_BENCHMARK_LIMITS.slugChars);
    expect(isTaskBenchmarkSlug(long)).toBe(true);
  });

  test('accepts only Station slugs', () => {
    expect(isTaskBenchmarkSlug('fix-webhook')).toBe(true);
    for (const value of ['', '-a', 'a-', 'A', 'a_b', '../x', 'a'.repeat(65)])
      expect(isTaskBenchmarkSlug(value)).toBe(false);
  });

  test('matches the schema shorthand for a full commit only', () => {
    const sha = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
    expect(
      OPEN_FACTORY_SHORTHAND_REPO_REF.test(`github.com:acme/payments@${sha}`),
    ).toBe(true);
    expect(
      OPEN_FACTORY_SHORTHAND_REPO_REF.test(
        `gitlab.com:group/sub/payments@${sha}`,
      ),
    ).toBe(true);
    expect(
      OPEN_FACTORY_SHORTHAND_REPO_REF.test(
        `github.com:acme/payments@${sha.slice(0, 12)}`,
      ),
    ).toBe(false);
    expect(OPEN_FACTORY_SHORTHAND_REPO_REF.test(`github.com:acme@${sha}`)).toBe(
      false,
    );
  });

  test('recognizes its refusal codes', () => {
    expect(isTaskBenchmarkRefusalCode('task_benchmark_privacy')).toBe(true);
    expect(isTaskBenchmarkRefusalCode('feature_preview_disabled')).toBe(true);
    expect(isTaskBenchmarkRefusalCode('forbidden')).toBe(false);
  });
});
