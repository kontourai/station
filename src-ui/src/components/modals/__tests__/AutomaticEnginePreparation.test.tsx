/** @vitest-environment jsdom */
import { engineId } from '@kontourai/station-contracts/agent-identity';
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  current: true,
  engines: [] as ExternalEngineReadinessProjection[],
  connect: vi.fn(),
  materialize: vi.fn(),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'a',
    isCurrent: () => state.current,
  }),
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({
    data: { externalEngines: state.engines },
    isLoading: false,
    isFetching: false,
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  useConnectAndMaterializeEngineMutation: () => ({
    mutateAsync: state.connect,
  }),
  useMaterializeEngineAgentMutation: () => ({ mutateAsync: state.materialize }),
}));

import { AutomaticEnginePreparation } from '../AutomaticEnginePreparation';

afterEach(() => {
  cleanup();
  state.current = true;
  state.engines = [];
  state.connect.mockReset();
  state.materialize.mockReset();
});
test('connects an installed app using the owning API and refreshes before completion', async () => {
  state.engines = [
    {
      engineId: engineId('codex'),
      name: 'Codex',
      detected: true,
      ready: false,
      source: 'registry',
      reason: 'not_connected',
      registryEntryId: 'codex',
    },
  ];
  state.connect.mockResolvedValue({ data: {}, created: true });
  const refresh = vi.fn().mockResolvedValue(undefined);
  const done = vi.fn();
  render(
    <AutomaticEnginePreparation
      agents={[]}
      refresh={refresh}
      onComplete={done}
      onStart={vi.fn()}
      isCurrent={() => true}
    />,
  );
  await waitFor(() => expect(done).toHaveBeenCalledWith('codex'));
  expect(state.connect).toHaveBeenCalledExactlyOnceWith('codex');
  expect(refresh).toHaveBeenCalledOnce();
  expect(refresh.mock.invocationCallOrder[0]).toBeLessThan(
    done.mock.invocationCallOrder[0]!,
  );
});
test('never enables an explicitly disabled app', async () => {
  state.engines = [
    {
      engineId: engineId('codex'),
      name: 'Codex',
      detected: true,
      ready: false,
      source: 'registry',
      reason: 'disabled',
    },
  ];
  const done = vi.fn();
  render(
    <AutomaticEnginePreparation
      agents={[]}
      refresh={vi.fn().mockResolvedValue(undefined)}
      onComplete={done}
      onStart={vi.fn()}
      isCurrent={() => true}
    />,
  );
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(state.connect).not.toHaveBeenCalled();
  expect(state.materialize).not.toHaveBeenCalled();
});
// A cold app's first start continues on the server after the add answers.
// It is not a failure: the caller gets it as its own notice, never as the
// failure that the chat could not be prepared.
test('reports an app still on its first start as a notice, not a failure', async () => {
  const { EngineStillStartingError } = await vi.importActual<
    typeof import('@kontourai/station-sdk')
  >('@kontourai/station-sdk');
  state.engines = [
    {
      engineId: engineId('kiro'),
      name: 'Kiro CLI',
      detected: true,
      ready: false,
      source: 'registry',
      reason: 'not_connected',
      registryEntryId: 'kiro',
    },
  ];
  state.connect.mockRejectedValue(new EngineStillStartingError('Kiro CLI'));
  const done = vi.fn();
  render(
    <AutomaticEnginePreparation
      agents={[]}
      refresh={vi.fn().mockResolvedValue(undefined)}
      onComplete={done}
      onStart={vi.fn()}
      isCurrent={() => true}
    />,
  );
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  const [engine, failure, notice] = done.mock.calls[0]!;
  expect(engine).toBe('kiro');
  expect(failure).toBeUndefined();
  expect(notice).toContain('Kiro CLI is still starting for the first time.');
});

test('a failure Station has no cause for points at the Engines page', async () => {
  state.engines = [
    {
      engineId: engineId('goose'),
      name: 'Goose',
      detected: true,
      ready: false,
      source: 'registry',
      reason: 'not_connected',
      registryEntryId: 'goose',
    },
  ];
  state.connect.mockRejectedValue(
    new Error('Goose did not connect. spawn: not installed'),
  );
  const done = vi.fn();
  render(
    <AutomaticEnginePreparation
      agents={[]}
      refresh={vi.fn().mockResolvedValue(undefined)}
      onComplete={done}
      onStart={vi.fn()}
      isCurrent={() => true}
    />,
  );
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  const text = done.mock.calls[0]![1];
  expect(text).toContain(
    'Open it in Customize › Engines to see what it needs.',
  );
  expect(text).not.toContain('Try again in a moment.');
  expect(text).not.toContain('spawn: not installed');
});

test('a failed candidate with a recorded start failure names the cause', async () => {
  state.engines = [
    {
      engineId: engineId('goose'),
      name: 'Goose',
      detected: true,
      ready: false,
      source: 'registry',
      reason: 'not_connected',
      registryEntryId: 'goose',
    },
  ];
  state.connect.mockImplementation(async () => {
    throw Object.assign(new Error('Goose did not connect. spawn: ENOENT'), {
      name: 'EngineDidNotConnectError',
      engineName: 'Goose',
      lastError: { phase: 'spawn', message: 'spawn goose ENOENT' },
    });
  });
  const done = vi.fn();
  render(
    <AutomaticEnginePreparation
      agents={[]}
      refresh={vi.fn().mockResolvedValue(undefined)}
      onComplete={done}
      onStart={vi.fn()}
      isCurrent={() => true}
    />,
  );
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  const [, failure] = done.mock.calls[0]!;
  expect(failure).toBe(
    "Station couldn't start Goose. Check that it's installed on the computer Station runs on.",
  );
});

test.each(['success', 'failure'])(
  'a late registry %s after an account change cannot refresh or report back',
  async (outcome) => {
    state.engines = ['codex'].map((id) => ({
      engineId: engineId(id),
      name: id,
      detected: true,
      ready: false,
      source: 'registry',
      reason: 'not_connected',
      registryEntryId: id,
    }));
    const refresh = vi.fn();
    const done = vi.fn();
    state.connect.mockImplementationOnce(async () => {
      state.current = false;
      if (outcome === 'failure') throw new Error('previous account');
      return { data: {}, created: true };
    });
    await act(async () => {
      render(
        <AutomaticEnginePreparation
          agents={[]}
          refresh={refresh}
          onComplete={done}
          onStart={vi.fn()}
          isCurrent={() => true}
        />,
      );
    });
    expect(state.connect).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
  },
);

test('with several apps found, it asks and sets up only the one chosen', async () => {
  state.engines = [
    ['codex', 'Codex'],
    ['goose', 'Goose'],
  ].map(([id, name]) => ({
    engineId: engineId(id!),
    name: name!,
    detected: true,
    ready: false,
    source: 'registry',
    reason: 'not_connected',
    registryEntryId: id,
  }));
  state.connect.mockResolvedValue({ data: {}, created: true });
  const done = vi.fn();
  render(
    <AutomaticEnginePreparation
      agents={[]}
      refresh={vi.fn().mockResolvedValue(undefined)}
      onComplete={done}
      onStart={vi.fn()}
      isCurrent={() => true}
    />,
  );
  await screen.findByRole('group', { name: 'Which engine should do this?' });
  expect(state.connect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Goose' }));
  await waitFor(() => expect(done).toHaveBeenCalledWith('goose'));
  expect(state.connect).toHaveBeenCalledExactlyOnceWith('goose');
});
