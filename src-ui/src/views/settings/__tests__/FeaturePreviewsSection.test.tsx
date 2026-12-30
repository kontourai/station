/** @vitest-environment jsdom */

import { DOCKER_REPAIRS_ON_WINDOWS } from '@kontourai/station-contracts/isolated-repair';
import { StationHttpError } from '@kontourai/station-sdk';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  query: {
    isLoading: false,
    error: null as Error | null,
    data: [] as Array<{
      id: string;
      label: string;
      description: string;
      enabled: boolean;
      graduated?: boolean;
    }>,
    refetch: vi.fn(),
  },
  mutate: vi.fn(),
  /** Re-renders the section, as the query does when its data changes. */
  refresh: undefined as undefined | (() => void),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const React = await import('react');
  return {
    StationHttpError: (
      await importOriginal<typeof import('@kontourai/station-sdk')>()
    ).StationHttpError,
    useFeaturePreviewsQuery: () => {
      const [, bump] = React.useState(0);
      state.refresh = () => bump((count) => count + 1);
      return state.query;
    },
    useUpdateFeaturePreviewMutation: () => ({
      isPending: false,
      error: null,
      mutate: state.mutate,
    }),
  };
});

import { COORDINATOR_PRODUCT_NAME } from '../../../lib/productNames';
import { describeStationFailure } from '../../../utils/stationFailure';
import { FeaturePreviewsSection } from '../FeaturePreviewsSection';

// archive#3313: the standalone /feature-previews view retired into this
// Settings section; these are its behavior pins, carried over.
describe('FeaturePreviewsSection', () => {
  test('renders the canonical loading rows while preview truth is pending', () => {
    state.query.isLoading = true;
    render(<FeaturePreviewsSection />);
    expect(
      screen.getByRole('status', { name: 'Loading feature previews' }),
    ).toBeTruthy();
    state.query.isLoading = false;
  });

  test('keeps the experimental framing the standalone view carried', () => {
    render(<FeaturePreviewsSection />);
    expect(
      screen.getByText('Try features that are still being evaluated.'),
    ).toBeTruthy();
  });

  test('distinguishes an honest empty catalog from a failed catalog load', () => {
    const { container, rerender } = render(<FeaturePreviewsSection />);
    expect(screen.getByText('No previews are currently offered')).toBeTruthy();
    // `variant="prominent"`, as the standalone view rendered it — an empty
    // previews catalog is the whole section's state, not one row's.
    expect(
      container.querySelector('.empty--prominent'),
      'the empty catalog must keep the prominent Empty variant',
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Previews appear here only when this Station build can exercise them.',
      ),
    ).toBeTruthy();

    state.query.error = new Error('store unavailable');
    rerender(<FeaturePreviewsSection />);
    expect(screen.getByText("Couldn't load feature previews")).toBeTruthy();
    // What the shared translator can safely say, never a fixed guess, and the
    // family's one ghost Retry rather than a bare button.
    expect(
      screen.getByText(describeStationFailure(state.query.error).body),
    ).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(retry.classList.contains('button--ghost')).toBe(true);
  });

  test('a catalog containing only graduated capabilities offers no switches', () => {
    state.query.error = null;
    state.query.data = [
      {
        id: 'workload-budget-settings',
        label: 'Workload budget settings',
        description: 'Now in Host options.',
        enabled: true,
        graduated: true,
      },
    ];
    render(<FeaturePreviewsSection />);
    expect(screen.getByText('No previews are currently offered')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  test('renders a server-backed toggle for a runtime-offered preview, inside the settings section shell', () => {
    state.query.error = null;
    state.query.data = [
      {
        id: 'fleet-consumer-probes',
        label: 'Fleet consumer probes',
        description: 'Consumes a real branch.',
        enabled: false,
      },
    ];
    const { container } = render(<FeaturePreviewsSection />);
    expect(
      screen.getByRole('switch', { name: 'Enable Fleet consumer probes' }),
    ).toBeTruthy();
    // Two different deep links, two different DOM ids. `?view=` resolves the
    // SECTION id through useSectionNavigation (`section-<view>`)…
    expect(container.querySelector('#section-feature-previews')).toBeTruthy();
    // …while `?highlight=` resolves the CATALOG id through
    // `document.getElementById` and gives up silently if it is absent, which
    // is what made this entry's highlight link go nowhere. It needs both the
    // id and the focusable tabIndex every PageRow-backed entry has.
    const catalogEntry = container.querySelector<HTMLElement>(
      '[data-catalog-id="feature-previews"]',
    );
    expect(catalogEntry).toBeTruthy();
    expect(catalogEntry!.id).toBe('feature-previews');
    expect(catalogEntry!.tabIndex).toBe(-1);
  });

  test('a host restriction stops retries to turn a preview on but still lets its owner turn it off', async () => {
    state.query.error = null;
    const offered = {
      id: 'fixture-unsupported-host',
      label: 'Isolated GitHub repairs',
      description: 'Run bounded repairs in Docker.',
      enabled: false,
      unavailable: DOCKER_REPAIRS_ON_WINDOWS,
    };
    const { unavailable, ...supported } = offered;
    state.query.data = [supported];
    state.mutate
      .mockReset()
      .mockImplementation(
        (_: unknown, options: { onError: (error: Error) => void }) =>
          options.onError(
            new StationHttpError(409, 'Another device changed it', {
              persisted: false,
            }),
          ),
      );
    const { rerender } = render(<FeaturePreviewsSection />);
    fireEvent.click(screen.getByRole('switch'));
    await screen.findByRole('button', { name: 'Save again' });

    state.query.data = [offered];
    rerender(<FeaturePreviewsSection />);
    const control = () =>
      screen.getByRole<HTMLButtonElement>('switch', {
        name: 'Enable Isolated GitHub repairs',
        description: unavailable,
      });
    expect(control().disabled).toBe(true);
    expect(screen.getAllByText(unavailable)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Save again' })).toBeNull();

    state.query.data = [{ ...offered, enabled: true }];
    rerender(<FeaturePreviewsSection />);
    expect(control().disabled).toBe(false);
    fireEvent.click(control());
    fireEvent.click(await screen.findByRole('button', { name: 'Save again' }));
    await waitFor(() => expect(state.mutate).toHaveBeenCalledTimes(3));
    expect(state.mutate.mock.calls.map(([input]) => input)).toEqual([
      { id: offered.id, enabled: true },
      { id: offered.id, enabled: false },
      { id: offered.id, enabled: false },
    ]);
  });

  test('the coordinator preview row carries the product name Home uses', () => {
    state.query.error = null;
    state.query.data = [
      {
        id: 'coordinator-session',
        label: 'Coordinator chat',
        description: 'Make one chat your personal agent.',
        enabled: false,
      },
      {
        id: 'coordinator-picture',
        label: 'Coordinator working picture',
        description: 'Notes.',
        enabled: false,
      },
    ];
    render(<FeaturePreviewsSection />);
    expect(
      screen.getByText(`Coordinator chat (${COORDINATOR_PRODUCT_NAME})`),
    ).toBeTruthy();
    expect(screen.getByText('Coordinator working picture')).toBeTruthy();
  });

  test('a failed re-read keeps the rows already held, so a check cannot take the switches away', () => {
    state.query.error = new Error('read failed');
    state.query.data = [
      {
        id: 'fleet-consumer-probes',
        label: 'Fleet consumer probes',
        description: 'Consumes a real branch.',
        enabled: true,
      },
    ];
    render(<FeaturePreviewsSection />);
    expect(
      screen.getByRole('switch', { name: 'Enable Fleet consumer probes' }),
    ).toBeTruthy();
    expect(screen.queryByText("Couldn't load feature previews")).toBeNull();
    state.query.refetch.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(state.query.refetch).toHaveBeenCalledOnce();
    state.query.error = null;
  });

  test('filters the offered list locally, combines search and status, and restores focus when cleared', async () => {
    state.query.error = null;
    state.query.data = [
      {
        id: 'chat-workspace',
        label: 'Chat workspace',
        description: 'See your account.',
        enabled: true,
      },
      {
        id: 'coordinator-session',
        label: 'Coordinator chat',
        description: 'Plan work.',
        enabled: false,
      },
      {
        id: 'visual-skills',
        label: 'Visual skills',
        description: 'Plan lessons.',
        enabled: true,
      },
    ];
    state.mutate.mockReset();
    state.query.refetch.mockReset();
    render(<FeaturePreviewsSection />);
    const search = await screen.findByRole('searchbox', {
      name: 'Search previews',
    });
    expect(screen.getByText('2 of 3 previews enabled')).toBeTruthy();
    fireEvent.change(search, { target: { value: '  PLAN ' } });
    expect(
      screen.getAllByRole('switch').map((e) => e.getAttribute('aria-label')),
    ).toEqual(['Enable Coordinator chat', 'Enable Visual skills']);
    fireEvent.change(screen.getByRole('combobox', { name: 'Preview status' }), {
      target: { value: 'enabled' },
    });
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    expect(
      screen.getByRole('switch', { name: 'Enable Visual skills' }),
    ).toBeTruthy();
    fireEvent.change(search, { target: { value: COORDINATOR_PRODUCT_NAME } });
    expect(screen.getByText('No enabled previews match')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(document.activeElement).toBe(search);
    expect(screen.getAllByRole('switch')).toHaveLength(3);
    fireEvent.change(search, { target: { value: COORDINATOR_PRODUCT_NAME } });
    expect(
      screen.getByRole('switch', { name: 'Enable Coordinator chat' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getAllByRole('switch')).toHaveLength(3);
    expect(state.query.refetch).not.toHaveBeenCalled();
    expect(state.mutate).not.toHaveBeenCalled();
  });

  test('retains the save outcome when the last matching preview is disabled', async () => {
    state.query.error = null;
    const item = {
      id: 'visual-skills',
      label: 'Visual skills',
      description: 'Add a skill.',
      enabled: true,
    };
    state.query.data = [
      {
        id: 'chat-workspace',
        label: 'Chat workspace',
        description: 'Account.',
        enabled: true,
      },
      item,
    ];
    state.mutate
      .mockReset()
      .mockImplementation(
        (_: unknown, options: { onSuccess: (result: unknown) => void }) => {
          item.enabled = false;
          state.refresh?.();
          options.onSuccess({});
        },
      );
    render(<FeaturePreviewsSection />);
    fireEvent.change(await screen.findByRole('searchbox'), {
      target: { value: 'visual' },
    });
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'enabled' },
    });
    fireEvent.click(
      screen.getByRole('switch', { name: 'Enable Visual skills' }),
    );
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(
      screen
        .getByRole('switch', { name: 'Enable Visual skills' })
        .getAttribute('aria-checked'),
    ).toBe('false');
    expect(state.mutate).toHaveBeenCalledOnce();
  });

  describe('a save whose answer never came (IS-07)', () => {
    const memberPasskeys = (enabled: boolean) => ({
      id: 'member-passkeys',
      label: 'Member passkeys',
      description: 'Passkeys for members.',
      enabled,
    });
    const flip = () =>
      fireEvent.click(
        screen.getByRole('switch', { name: 'Enable Member passkeys' }),
      );
    const timedOut = () =>
      state.mutate.mockImplementation((_: unknown, options: any) =>
        options.onError(new StationHttpError(504, 'Gateway Timeout')),
      );

    test('a read that names the setting as asked, when it was not, confirms it: Saved, in the row’s outcome slot, with one write', async () => {
      state.query.error = null;
      state.query.data = [memberPasskeys(false)];
      state.mutate.mockReset();
      timedOut();
      // The Station answers the fresh read with the setting as it now is, and
      // the list the switch reads is the one that read refreshed.
      state.query.refetch.mockReset();
      state.query.refetch.mockImplementation(async () => {
        state.query.data = [memberPasskeys(true)];
        queueMicrotask(() => act(() => state.refresh?.()));
        return { isError: false, data: [memberPasskeys(true)] };
      });
      const { container } = render(<FeaturePreviewsSection />);
      flip();
      expect(await screen.findByText('Saved')).toBeTruthy();
      expect(state.mutate).toHaveBeenCalledTimes(1);
      expect(
        container.querySelector('.page-row > .settled-outcome')?.textContent,
      ).toContain('Saved');
      expect(
        container.querySelector('.page-row__control [role="switch"]'),
      ).toBeTruthy();
      expect(screen.queryByText("Couldn't confirm")).toBeNull();
    });

    test('a stale read after a write that landed proves nothing: Station goes on looking and never says Not saved', async () => {
      state.query.error = null;
      state.query.data = [memberPasskeys(false)];
      state.mutate.mockReset();
      timedOut();
      state.query.refetch.mockReset();
      // The read still answers the old value.
      state.query.refetch.mockResolvedValue({
        isError: false,
        data: [memberPasskeys(false)],
      });
      render(<FeaturePreviewsSection />);
      flip();
      expect(
        await screen.findByText(/^No answer yet/, undefined, { timeout: 6000 }),
      ).toBeTruthy();
      expect(screen.queryByText(/^Not saved/)).toBeNull();
      expect(screen.queryByRole('button', { name: /Check|again/ })).toBeNull();
      expect(state.query.refetch.mock.calls.length).toBeGreaterThan(1);
      // A lost change is only looked up here, never sent again by itself.
      expect(state.mutate).toHaveBeenCalledTimes(1);
    });

    test('a read that cannot answer keeps saving, and a later one that names the setting ends Saved without a press', async () => {
      state.query.error = null;
      state.query.data = [memberPasskeys(false)];
      state.mutate.mockReset();
      timedOut();
      state.query.refetch.mockReset();
      state.query.refetch.mockResolvedValue({ isError: true });
      render(<FeaturePreviewsSection />);
      flip();
      expect(
        await screen.findByText(/^No answer yet/, undefined, { timeout: 6000 }),
      ).toBeTruthy();
      state.query.refetch.mockImplementation(async () => {
        state.query.data = [memberPasskeys(true)];
        queueMicrotask(() => act(() => state.refresh?.()));
        return { isError: false, data: [memberPasskeys(true)] };
      });
      await waitFor(() => expect(screen.getByText('Saved')).toBeTruthy(), {
        timeout: 9000,
      });
      expect(state.mutate).toHaveBeenCalledTimes(1);
    });

    test('Saved is never shown beside a switch that still shows the old value', async () => {
      state.query.error = null;
      state.query.data = [memberPasskeys(false)];
      state.mutate.mockReset();
      // The write answers, but the list the switch reads has not caught up.
      state.mutate.mockImplementation((_: unknown, options: any) =>
        options.onSuccess({}),
      );
      state.query.refetch.mockReset();
      render(<FeaturePreviewsSection />);
      flip();
      expect(await screen.findByText('Saving…')).toBeTruthy();
      expect(screen.queryByText('Saved')).toBeNull();
      const switchEl = screen.getByRole('switch', {
        name: 'Enable Member passkeys',
      });
      expect(switchEl.getAttribute('aria-checked')).toBe('false');
    });

    test('a refusal Station marked as made before it stored anything reads Not saved · Save again, with what it said', async () => {
      state.query.error = null;
      state.query.data = [memberPasskeys(false)];
      state.mutate.mockReset();
      state.mutate.mockImplementation((_: unknown, options: any) =>
        options.onError(
          new StationHttpError(409, 'Another device changed it', {
            persisted: false,
          }),
        ),
      );
      render(<FeaturePreviewsSection />);
      flip();
      expect(
        await screen.findByText('Not saved: Another device changed it.'),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Save again' })).toBeTruthy();
    });
  });
});
