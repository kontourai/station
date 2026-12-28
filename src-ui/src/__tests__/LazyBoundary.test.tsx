// @vitest-environment jsdom

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, test, vi } from 'vitest';
import {
  LazyBoundary,
  LazyBoundaryPlacementProvider,
} from '../components/LazyBoundary';
import { publishStationReachability } from '../hooks/useOwnFailure';

describe('LazyBoundary', () => {
  test('keeps component props coupled to the loaded component type', () => {
    const load = async () => ({
      default: ({ required }: { required: string }) => <div>{required}</div>,
    });

    const valid = (
      <LazyBoundary
        load={load}
        componentProps={{ required: 'checked' }}
        pending={null}
      />
    );
    expect(valid).toBeTruthy();

    const invalid = (
      <LazyBoundary
        load={load}
        // @ts-expect-error -- loader props and componentProps must stay coupled.
        componentProps={{ renamed: 'unchecked' }}
        pending={null}
      />
    );
    expect(invalid).toBeTruthy();
  });

  test('contains a rejected import and retries it without unmounting siblings', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockResolvedValueOnce({ default: () => <div>Loaded transcript</div> });
    const composerClick = vi.fn();

    render(
      <>
        <button type="button" onClick={composerClick}>
          Composer action
        </button>
        <LazyBoundary
          load={load}
          componentProps={{}}
          pending={<div>Loading transcript</div>}
        />
      </>,
    );

    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't load this part of Station.",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Composer action' }));
    expect(composerClick).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Loaded transcript')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });

  test('shows its supplied skeleton fallback until the import resolves', async () => {
    let resolveImport:
      | ((module: { default: () => ReactElement }) => void)
      | undefined;
    const load = vi.fn(
      () =>
        new Promise<{ default: () => ReactElement }>((resolve) => {
          resolveImport = resolve;
        }),
    );

    render(
      <LazyBoundary
        load={load}
        componentProps={{}}
        pending={<div role="status">Conversation skeleton</div>}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain(
      'Conversation skeleton',
    );
    resolveImport?.({ default: () => <div>Loaded conversation</div> });
    expect(await screen.findByText('Loaded conversation')).toBeTruthy();
  });

  test('a boundary that shares its loader renders at once on a later mount, without a second import', async () => {
    const load = vi.fn(async () => ({
      default: ({ label }: { label: string }) => <div>{label}</div>,
    }));

    render(
      <LazyBoundary
        load={load}
        componentProps={{ label: 'First mark' }}
        pending={<div>Pending first</div>}
        shareAcrossMounts
      />,
    );
    expect(await screen.findByText('First mark')).toBeTruthy();

    render(
      <LazyBoundary
        load={load}
        componentProps={{ label: 'Second mark' }}
        pending={<div>Pending second</div>}
        shareAcrossMounts
      />,
    );
    // Synchronously after mount: no pending state, no second import.
    expect(screen.queryByText('Pending second')).toBeNull();
    expect(screen.getByText('Second mark')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('after a shared rejection, a boundary mounted later imports again', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockResolvedValueOnce({ default: () => <div>Loaded later</div> });

    const first = render(
      <LazyBoundary
        load={load}
        componentProps={{}}
        pending={null}
        unavailable={() => <div>Unavailable</div>}
        shareAcrossMounts
      />,
    );
    expect(await screen.findByText('Unavailable')).toBeTruthy();
    first.unmount();

    render(
      <LazyBoundary
        load={load}
        componentProps={{}}
        pending={null}
        shareAcrossMounts
      />,
    );
    expect(await screen.findByText('Loaded later')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });

  test('reopens after a shared import rejects while its last reader is unmounted', async () => {
    let rejectFirstImport!: (reason: Error) => void;
    const firstImport = new Promise<{ default: () => ReactElement }>(
      (_resolve, reject) => {
        rejectFirstImport = reject;
      },
    );
    const load = vi
      .fn()
      .mockReturnValueOnce(firstImport)
      .mockResolvedValueOnce({ default: () => <div>Loaded next reader</div> });
    const surface = (
      <LazyBoundary
        load={load}
        componentProps={{}}
        pending={<div role="status">Preparing reader</div>}
        shareAcrossMounts
      />
    );

    const first = render(surface);
    expect(screen.getByRole('status').textContent).toBe('Preparing reader');
    first.unmount();
    await act(async () => rejectFirstImport(new Error('chunk unavailable')));

    render(surface);
    expect(await screen.findByText('Loaded next reader')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  test('without sharing, each mount suspends and imports on its own, as before', async () => {
    const load = vi.fn(async () => ({
      default: ({ label }: { label: string }) => <div>{label}</div>,
    }));

    render(
      <LazyBoundary
        load={load}
        componentProps={{ label: 'First surface' }}
        pending={null}
      />,
    );
    expect(await screen.findByText('First surface')).toBeTruthy();

    render(
      <LazyBoundary
        load={load}
        componentProps={{ label: 'Second surface' }}
        pending={<div>Pending second</div>}
      />,
    );
    expect(screen.getByText('Pending second')).toBeTruthy();
    expect(await screen.findByText('Second surface')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  test('with sharing, Retry after a rejection imports again and renders', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('chunk unavailable'))
      .mockResolvedValueOnce({ default: () => <div>Loaded on retry</div> });

    render(
      <LazyBoundary
        load={load}
        componentProps={{}}
        pending={null}
        unavailable={(action) => (
          <button type="button" onClick={action.onClick}>
            Try the chunk again
          </button>
        )}
        shareAcrossMounts
      />,
    );

    fireEvent.click(
      await screen.findByRole('button', { name: 'Try the chunk again' }),
    );
    expect(await screen.findByText('Loaded on retry')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });
});

describe('LazyBoundary inside the sidebar', () => {
  const failing = () =>
    vi.fn().mockRejectedValueOnce(new Error('chunk unavailable'));
  const surface = { id: 'sidebar-apps', label: 'apps' };

  test("a row placement is the compact row: Couldn't load apps, one Retry, Reload under the overflow", async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const load = failing().mockResolvedValueOnce({
      default: () => <div>Apps loaded</div>,
    });
    render(
      <LazyBoundaryPlacementProvider value="row">
        <LazyBoundary
          load={load}
          componentProps={{}}
          pending={null}
          surface={surface}
        />
      </LazyBoundaryPlacementProvider>,
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Couldn't load apps");
    // Not the bordered card, and no second visible button.
    expect(document.querySelector('.lazy-boundary__error')).toBeNull();
    expect(alert.querySelector('.error-state')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);

    // Reload lives behind the row's overflow.
    fireEvent.click(
      screen.getByRole('button', { name: 'More options for apps' }),
    );
    expect(
      await screen.findByRole('menuitem', { name: 'Reload Station' }),
    ).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Apps loaded')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });

  test("the overflow's Reload reloads the page", async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, reload },
    });
    try {
      render(
        <LazyBoundaryPlacementProvider value="row">
          <LazyBoundary
            load={failing()}
            componentProps={{}}
            pending={null}
            surface={surface}
          />
        </LazyBoundaryPlacementProvider>,
      );
      await screen.findByRole('alert');
      fireEvent.click(
        screen.getByRole('button', { name: 'More options for apps' }),
      );
      fireEvent.click(
        await screen.findByRole('menuitem', { name: 'Reload Station' }),
      );
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: original,
      });
      consoleError.mockRestore();
    }
  });

  test('the icon rail draws one mark that retries, with no words', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const load = failing().mockResolvedValueOnce({
      default: () => <div>Apps loaded</div>,
    });
    render(
      <LazyBoundaryPlacementProvider value="rail">
        <LazyBoundary
          load={load}
          componentProps={{}}
          pending={null}
          surface={surface}
        />
      </LazyBoundaryPlacementProvider>,
    );
    const mark = await screen.findByRole('button', {
      name: "Couldn't load apps. Retry",
    });
    expect(mark.textContent).toBe('');
    fireEvent.click(mark);
    expect(await screen.findByText('Apps loaded')).toBeTruthy();
    consoleError.mockRestore();
  });

  test('while Station is away, a lost part says that it comes back, with nothing to press', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const missing = (mark: string) => () =>
      Promise.reject(Object.assign(new TypeError(mark), { [mark]: true }));
    act(() => publishStationReachability(false));
    try {
      const { container } = render(
        <>
          <LazyBoundary
            load={missing('lost')}
            componentProps={{}}
            surface={surface}
          />
          <LazyBoundary
            load={missing('refused')}
            componentProps={{}}
            surface={{ id: 'notices', label: 'notices' }}
          />
        </>,
      );
      const part = (id: string) =>
        container.querySelector<HTMLElement>(`[data-lazy-surface="${id}"]`)!;
      await screen.findByText("Couldn't load apps. Comes back with Station.");
      expect(within(part(surface.id)).queryAllByRole('button')).toEqual([]);
      // Somebody else answered, a sign-in page for one: a reload shows it.
      await screen.findByText("Couldn't load notices.");
      expect(within(part('notices')).getAllByRole('button')).toHaveLength(2);

      // Station is back and the part is still missing: now a press may help.
      act(() => publishStationReachability(true));
      expect(within(part(surface.id)).getAllByRole('button')).toHaveLength(2);
    } finally {
      act(() => publishStationReachability(true));
      consoleError.mockRestore();
    }
  });

  test('outside the sidebar the page card is unchanged', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    render(
      <LazyBoundary
        load={failing()}
        componentProps={{}}
        pending={null}
        surface={surface}
      />,
    );
    await screen.findByRole('alert');
    expect(document.querySelector('.lazy-boundary__error')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Reload Station' })).toBeTruthy();
    consoleError.mockRestore();
  });
});
