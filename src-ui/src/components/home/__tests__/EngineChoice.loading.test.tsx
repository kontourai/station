// @vitest-environment jsdom
/**
 * The first Home without an engine, before the part that knows the installer is
 * there: the whole choice stands at its size, and only Install waits.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PartAction } from '../../LazyBoundary';

const part = vi.hoisted(() => ({
  state: 'on its way' as 'on its way' | 'not loaded',
  retry: vi.fn<() => void>(),
}));
vi.mock('../../LazyBoundary', () => ({
  LazyBoundary: ({
    pending,
    unavailable,
  }: {
    pending: ReactNode;
    unavailable?: (action: PartAction) => ReactNode;
  }) =>
    part.state === 'on its way'
      ? pending
      : unavailable?.({
          label: 'Retry',
          onClick: part.retry,
          needs: false,
          again: vi.fn(),
        }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({
    isSuccess: true,
    data: {
      externalEngines: ['claude', 'codex'].map((engineId) => ({
        engineId,
        install: { command: `install ${engineId}` },
      })),
    },
  }),
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ deviceClass: 'host' }),
}));

import { markHomeStartPainted } from '../../../app-shell/after-home-paint';
import { EngineChoice } from '../EngineChoice';

const mount = () => {
  render(
    <EngineChoice
      hostName="Studio Mac"
      installCheck={{ checks: {}, look: vi.fn() }}
      onInstall={vi.fn()}
      onConnectProvider={vi.fn()}
    />,
  );
  // The part that knows the installer is asked for after Home's first view.
  act(() => {
    markHomeStartPainted();
    vi.advanceTimersByTime(0);
  });
};
const buttons = () =>
  screen
    .getAllByRole<HTMLButtonElement>('button')
    .map((button) => [button.textContent, button.disabled]);

beforeEach(() => {
  vi.useFakeTimers();
  part.state = 'on its way';
  part.retry = vi.fn<() => void>();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test('the whole choice is there at once, and Install says after a moment what it waits for', () => {
  mount();
  expect(
    screen.getAllByRole('heading').map((heading) => heading.textContent),
  ).toEqual([
    'Pick what will do the work',
    'Claude Code',
    'Codex',
    'Station’s own engine',
  ]);
  expect(buttons()).toEqual([
    ['Install Claude Code', true],
    ['Install Codex', true],
    ['Connect a provider', false],
  ]);
  act(() => vi.advanceTimersByTime(1_000));
  expect(buttons()).toEqual([
    ['Checking…', true],
    ['Checking…', true],
    ['Connect a provider', false],
  ]);
});

test('a part that cannot be loaded says so on its card and is asked for again', () => {
  part.state = 'not loaded';
  mount();
  expect(
    screen.getAllByText('Station couldn’t check this install on Studio Mac.'),
  ).toHaveLength(2);
  fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]);
  expect(part.retry).toHaveBeenCalledOnce();
});
