// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import { registerConnectionCandidateProvider } from '../core/connectionCandidates';
import type { StorageAdapter } from '../core/types';
import { ConnectionManagerModalContent } from '../react/ConnectionManagerModalContent';
import { ConnectionsProvider } from '../react/ConnectionsContext';

// A provider with a visibility check (desktop Nearby) is offered only after
// the check admits it for the selected Station, asked on every open.

function memoryAdapter(): StorageAdapter {
  const values: Record<string, string> = {};
  return {
    get: (key) => values[key] ?? null,
    set: (key, value) => {
      values[key] = value;
    },
    remove: (key) => {
      delete values[key];
    },
  };
}

const checkCompatibleHost = async () => ({
  verdict: 'compatible' as const,
  blocking: false,
  reason: 'Station is compatible with this app.',
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const findButton = () =>
  screen.queryByRole('button', { name: 'Find nearby Stations' });

let unregister: (() => void) | undefined;
const answers: ReturnType<typeof deferred<boolean>>[] = [];
const discover = vi.fn(async () => []);

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  answers.length = 0;
  discover.mockClear();
  unregister = registerConnectionCandidateProvider({
    id: 'test.desktop-admission',
    available: () => {
      const answer = deferred<boolean>();
      answers.push(answer);
      return answer.promise;
    },
    discover,
  });
});

afterEach(() => {
  cleanup();
  unregister?.();
  vi.unstubAllGlobals();
});

function open(store: ConnectionStore, presentation?: 'page') {
  return render(
    <ConnectionsProvider store={store}>
      <ConnectionManagerModalContent
        onClose={vi.fn()}
        checkHealth={vi.fn(async () => false)}
        checkCompatibility={checkCompatibleHost}
        presentation={presentation}
        onOpenStep={presentation ? vi.fn() : undefined}
      />
    </ConnectionsProvider>,
  );
}

function storeWithTwoStations() {
  const store = new ConnectionStore({ storage: memoryAdapter() });
  const first = store.add('First Station', 'https://first.example.test');
  const second = store.add('Second Station', 'https://second.example.test');
  store.setActive(first.id);
  return { store, first, second };
}

describe('desktop Nearby visibility', () => {
  it('stays hidden while the admission is unanswered and appears once it admits', async () => {
    const { store } = storeWithTwoStations();
    open(store);
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(findButton()).toBeNull();
    await act(async () => answers[0].resolve(true));
    expect(findButton()).not.toBeNull();
    expect(discover).not.toHaveBeenCalled();
  });

  it.each([
    [
      'refused',
      (answer: ReturnType<typeof deferred<boolean>>) => answer.resolve(false),
    ],
    [
      'unreadable',
      (answer: ReturnType<typeof deferred<boolean>>) =>
        answer.reject(new Error('older host')),
    ],
  ])('keeps the button hidden when admission is %s', async (_label, settle) => {
    const { store } = storeWithTwoStations();
    open(store);
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => settle(answers[0]));
    expect(findButton()).toBeNull();
    expect(discover).not.toHaveBeenCalled();
  });

  it('asks again on every open instead of reusing an earlier answer', async () => {
    const { store } = storeWithTwoStations();
    const first = open(store);
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0].resolve(false));
    expect(findButton()).toBeNull();
    first.unmount();

    // The preview was turned on while the panel was closed.
    open(store);
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(findButton()).toBeNull();
    await act(async () => answers[1].resolve(true));
    expect(findButton()).not.toBeNull();
  });

  it('hides and asks again when the selected Station changes', async () => {
    const { store, second } = storeWithTwoStations();
    open(store);
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0].resolve(true));
    expect(findButton()).not.toBeNull();

    act(() => {
      store.setActive(second.id);
    });
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(findButton()).toBeNull();
    await act(async () => answers[1].resolve(false));
    expect(findButton()).toBeNull();
  });

  it('ignores a late answer for the previously selected Station', async () => {
    const { store, second } = storeWithTwoStations();
    open(store);
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => {
      store.setActive(second.id);
    });
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[0].resolve(true));
    expect(findButton()).toBeNull();
    await act(async () => answers[1].resolve(true));
    expect(findButton()).not.toBeNull();
  });

  it('asks again on the persistent Stations page when the window regains focus or visibility', async () => {
    // The page lists Stations; its Nearby step opens in the dialog. It still
    // re-asks, so a preview turned on or off elsewhere is never read stale.
    const { store } = storeWithTwoStations();
    open(store, 'page');
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0].resolve(false));

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1].resolve(true));

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(answers).toHaveLength(3));
    await act(async () => answers[2].resolve(false));
    expect(discover).not.toHaveBeenCalled();
  });

  it('does not re-ask on focus in the dialog, which asks once per open', async () => {
    const { store } = storeWithTwoStations();
    open(store);
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0].resolve(true));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await act(async () => {});
    expect(answers).toHaveLength(1);
    expect(findButton()).not.toBeNull();
  });
});
