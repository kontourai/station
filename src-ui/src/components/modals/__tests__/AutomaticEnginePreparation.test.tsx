/** @vitest-environment jsdom */
import { engineId } from '@kontourai/station-contracts/agent-identity';
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import { act, cleanup, render, waitFor } from '@testing-library/react';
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

import {
  AutomaticEnginePreparation,
  preparationFeedbackText,
} from '../AutomaticEnginePreparation';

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

// One app failed and another is still starting: the failure is shown, and
// the still-starting notice is kept beside it rather than dropped.
test('keeps a still-starting notice alongside another app failure', async () => {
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
  state.connect.mockImplementation(async (id: string) => {
    if (id === 'kiro') throw new EngineStillStartingError('Kiro CLI');
    throw new Error('Goose did not connect. spawn: not installed');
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
  const [, failure, notice] = done.mock.calls[0]!;
  const text = preparationFeedbackText(failure, notice);
  // Station has no cause for a plain failure, so it points at the Engines
  // page instead of telling the person to try again.
  expect(text).toContain(
    'Open it in Customize › Engines to see what it needs.',
  );
  expect(text).not.toContain('Try again in a moment.');
  expect(text).not.toContain('spawn: not installed');
  expect(text).toContain('Kiro CLI is still starting for the first time.');
  expect(preparationFeedbackText('failed.', undefined)).toBe('failed.');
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
  'a late registry %s after an account change cannot refresh or try a second engine',
  async (outcome) => {
    state.engines = ['codex', 'claude'].map((id) => ({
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
