import { describe, expect, test, vi } from 'vitest';
import {
  createOfferedModels,
  createProviderOfferedModels,
} from '../offered-models.js';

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

describe('createProviderOfferedModels', () => {
  const reader = (catalog: unknown) => {
    const readCatalog = vi.fn(
      async (_connectionId: string, _timeoutMs: number) => catalog,
    );
    return {
      readCatalog,
      offered: createProviderOfferedModels({
        readCatalog: readCatalog as never,
      }),
    };
  };
  const live = (...ids: string[]) => ({
    source: 'live',
    models: ids.map((id) => model(id)),
  });

  test('knows a model by its exact name, as the route that starts it does', async () => {
    const { offered } = reader(live('harbour-small:latest'));
    await expect(offered('ollama', 'harbour-small:latest')).resolves.toBe(true);
    await expect(offered('ollama', 'harbour-small')).resolves.toBe(false);
  });

  test.each([
    ['a list that could not be read', { source: 'unavailable', models: [] }],
    ['an older copy', { source: 'cached', models: [model('other')] }],
    ['a shortened list', { ...live('other'), truncated: true }],
    ['an empty list from a server that may not list its models', live()],
  ])('says nothing about %s', async (_name, catalog) => {
    await expect(
      reader(catalog).offered('ollama', 'harbour-small:latest'),
    ).resolves.toBe(undefined);
  });

  test('an empty list is an answer: the only model was removed', async () => {
    const { offered } = reader({ ...live(), emptyIsAnswer: true });
    await expect(offered('ollama', 'harbour-small:latest')).resolves.toBe(
      false,
    );
  });

  test('a model removed while an answer runs is gone for the next message', async () => {
    const { offered, readCatalog } = reader({
      source: 'live',
      models: [model('small')],
      emptyIsAnswer: true,
    });
    await expect(offered('ollama', 'small')).resolves.toBe(true);
    readCatalog.mockResolvedValue({
      source: 'live',
      models: [],
      emptyIsAnswer: true,
    });
    await expect(offered('ollama', 'small')).resolves.toBe(false);
  });

  test('a provider that stops in the middle of an answer is seen at once', async () => {
    // Accepting a message reads the list. The provider stops right after that,
    // which ends the answer and frees the message: it must not be sent.
    const { offered, readCatalog } = reader(live('small'));
    await expect(offered('ollama', 'small')).resolves.toBe(true);
    readCatalog.mockResolvedValue({
      source: 'unavailable',
      models: [],
      unreachable: 'Ollama',
    });
    await expect(offered('ollama', 'small')).resolves.toEqual({
      unreachable: 'Ollama',
    });
  });

  test('a connection nobody answers at is named, whatever the list would say', async () => {
    const { offered } = reader({
      source: 'unavailable',
      models: [],
      emptyIsAnswer: true,
      unreachable: 'Ollama',
    });
    await expect(offered('one', 'a')).resolves.toEqual({
      unreachable: 'Ollama',
    });
  });

  test('one that was silent before gets longer to answer, in a read of its own', async () => {
    const { offered, readCatalog } = reader(live('a'));
    await Promise.all([offered('one', 'a'), offered('one', 'a', true)]);
    expect(readCatalog.mock.calls).toEqual([
      ['one', 5_000],
      ['one', 15_000],
    ]);
  });

  test('messages that ask together share one read per connection, also a failed one', async () => {
    const { offered, readCatalog } = reader(live('a'));
    await Promise.all([offered('one', 'a'), offered('one', 'b')]);
    await offered('two', 'a');
    expect(readCatalog).toHaveBeenCalledTimes(2);
    await offered('one', 'a');
    expect(readCatalog).toHaveBeenCalledTimes(3);
    readCatalog.mockRejectedValueOnce(new Error('no list'));
    await expect(
      Promise.allSettled([offered('one', 'a'), offered('one', 'a')]),
    ).resolves.toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
    expect(readCatalog).toHaveBeenCalledTimes(4);
    await expect(offered('one', 'a')).resolves.toBe(true);
  });
});
