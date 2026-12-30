/**
 * @vitest-environment jsdom
 *
 * Messages that places write themselves for a part whose file is missing. The
 * boundary hands them one finished action, so none can go on offering Retry
 * where only a reload helps.
 */
import type { SettingDefinition } from '@kontourai/station-contracts/settings-registry';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  LazyBoundary,
  LazyBoundaryError,
  type LazyBoundaryLoad,
  LazyBoundaryPlacementProvider,
  RECOVERY_WAITS_MS,
} from '../components/LazyBoundary';
import { ReloadQuestion } from '../components/ReloadQuestion';
import { SettingRowStatus } from '../views/settings/SettingRowStatus';

const file = vi.hoisted(() => ({
  missing: {} as object | undefined,
  asked: 0,
}));
vi.mock('../views/settings/SettingInheritanceLayers', () => ({
  // Read when the place's own loader takes it: fails as a lost file does.
  get SettingInheritanceLayers() {
    file.asked += 1;
    if (file.missing)
      throw Object.assign(new TypeError('Failed to fetch'), file.missing);
    return () => <p>It comes from this Station.</p>;
  },
}));

const LOST = { lost: true };
const STUCK = { lost: true, stuck: true };
const reload = vi.fn();
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('location', { ...window.location, reload });
  reload.mockClear();
  file.missing = LOST;
  file.asked = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('where a value comes from: first lost, then refused by the browser, then here', async () => {
  render(
    <>
      <SettingRowStatus
        definition={
          {
            key: 'defaultWorkspaceIsolation',
            label: 'New chat workspace',
            descriptor: { kind: 'enum', values: ['shared', 'worktree'] },
          } as unknown as SettingDefinition
        }
      />
      <ReloadQuestion />
    </>,
  );
  const source = screen.getByRole('button', {
    name: 'Where New chat workspace comes from',
  });
  fireEvent.pointerDown(source);
  fireEvent.click(source);
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Reload Station' })).toBeNull();

  file.missing = STUCK;
  await wait(RECOVERY_WAITS_MS[0] + 100);
  const offered = await screen.findByRole('button', { name: 'Reload Station' });
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  // The press asks first, and Cancel keeps the page.
  fireEvent.click(offered);
  const question = screen.getByRole('alertdialog', { name: 'Reload Station?' });
  fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(reload).not.toHaveBeenCalled();

  // It is still asked for beside the offer.
  const asked = file.asked;
  file.missing = undefined;
  await wait(RECOVERY_WAITS_MS[1] + 100);
  expect(await screen.findByText('It comes from this Station.')).toBeTruthy();
  expect(file.asked).toBeGreaterThan(asked);
  expect(reload).not.toHaveBeenCalled();
});

test.each(['page', 'row', 'rail'] as const)(
  'the shared message offers one Reload Station in place of Retry (%s)',
  async (placement) => {
    const load: LazyBoundaryLoad = async () => {
      throw Object.assign(new TypeError('Failed to fetch'), STUCK);
    };
    fireEvent.pointerDown(document.body);
    render(
      <LazyBoundaryPlacementProvider value={placement}>
        <LazyBoundary
          load={load}
          componentProps={{}}
          pending={null}
          unavailable={(action) => (
            <LazyBoundaryError
              action={action}
              surface={{ id: 'apps', label: 'apps' }}
            />
          )}
        />
      </LazyBoundaryPlacementProvider>,
    );
    // In the sidebar nobody waits for a part, so it says so a little later.
    await wait(10_000);
    const buttons = await screen.findAllByRole('button');
    expect(
      buttons.map(
        (button) => button.getAttribute('aria-label') ?? button.textContent,
      ),
    ).toEqual([
      placement === 'rail'
        ? "Couldn't load apps. Reload Station"
        : 'Reload Station',
    ]);
    fireEvent.click(buttons[0]!);
    expect(reload).toHaveBeenCalledTimes(1);
  },
);
