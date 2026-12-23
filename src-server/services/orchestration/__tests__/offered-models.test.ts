import { describe, expect, test, vi } from 'vitest';
import { createOfferedModels } from '../offered-models.js';

const model = (id: string, resolvedModel?: string) => ({
  id,
  name: id,
  originalId: id,
  ...(resolvedModel ? { resolvedModel } : {}),
});

describe('createOfferedModels', () => {
  const reader = (catalog: unknown, now = () => 0) => {
    const readCatalogs = vi.fn(async () => new Map([['claude', catalog]]));
    return {
      readCatalogs,
      offered: createOfferedModels({
        readCatalogs: readCatalogs as never,
        now,
      }),
    };
  };

  test('answers from a live, complete list, under either of a model’s names', async () => {
    const { offered } = reader({
      source: 'live',
      models: [model('opus', 'claude-opus-5-6')],
    });
    await expect(offered('claude', 'opus')).resolves.toBe(true);
    await expect(offered('claude', 'claude-opus-5-6')).resolves.toBe(true);
    await expect(offered('claude', 'sonnet')).resolves.toBe(false);
  });

  test.each([
    ['no such connection', undefined],
    ['an unread list', { source: 'none', models: [] }],
    ['an older copy', { source: 'cached', models: [model('sonnet')] }],
    [
      'a shortened list',
      { source: 'live', truncated: true, models: [model('sonnet')] },
    ],
    ['an empty list', { source: 'live', models: [] }],
  ])('says nothing about %s', async (_name, catalog) => {
    await expect(reader(catalog).offered('claude', 'opus')).resolves.toBe(
      undefined,
    );
  });

  test('one read answers for a moment, and a failed read is not kept', async () => {
    let clock = 0;
    const { offered, readCatalogs } = reader(
      { source: 'live', models: [model('opus')] },
      () => clock,
    );
    await Promise.all([offered('claude', 'opus'), offered('claude', 'sonnet')]);
    expect(readCatalogs).toHaveBeenCalledTimes(1);
    clock = 30_000;
    readCatalogs.mockRejectedValueOnce(new Error('down'));
    await expect(offered('claude', 'opus')).rejects.toThrow('down');
    await expect(offered('claude', 'opus')).resolves.toBe(true);
    expect(readCatalogs).toHaveBeenCalledTimes(3);
  });
});
