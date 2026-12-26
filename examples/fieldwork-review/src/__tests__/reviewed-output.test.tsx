// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { FieldworkReview } from '../index';

vi.mock('@kontourai/station-sdk', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useNavigation: () => ({ selectedProject: 'review-project' }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('opening, closing, and leaving review make no output reads; an explicit check shows a failed read', async () => {
  vi.useFakeTimers();
  let open = false;
  let outputRequests = 0;
  vi.stubGlobal('fetch', async (input: string) => {
    if (input.endsWith('/open')) {
      open = true;
      return Response.json({
        review: { url: 'http://127.0.0.1:53122/#cap=fixture' },
      });
    }
    if (input.endsWith('/close')) {
      open = false;
      return Response.json({ success: true });
    }
    if (input.endsWith('/reviewed-output')) {
      outputRequests++;
      return Response.json(
        { success: false, error: 'Read failed' },
        { status: 500 },
      );
    }
    expect(input).toMatch(/\/review-project\/runs$/);
    return Response.json({
      runs: [
        {
          id: 'run-1',
          proposalCount: 1,
          createdAt: '2026-01-01T00:00:00Z',
          open,
        },
      ],
    });
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <FieldworkReview />
    </QueryClientProvider>,
  );
  const tick = async (milliseconds: number) => {
    await act(() => vi.advanceTimersByTimeAsync(milliseconds));
  };
  await tick(20);
  await tick(20);
  fireEvent.click(screen.getByRole('button', { name: 'Open review' }));
  await tick(20);
  expect(screen.getByTitle('Fieldwork review')).toBeTruthy();
  await tick(1500);
  expect(outputRequests).toBe(0);

  fireEvent.click(
    screen.getByRole('button', { name: 'Check reviewed output' }),
  );
  await tick(20);
  expect(screen.getByText('Could not read reviewed output.')).toBeTruthy();
  expect(outputRequests).toBe(1);

  fireEvent.click(screen.getByRole('button', { name: 'Close review' }));
  await tick(20);
  expect(screen.queryByTitle('Fieldwork review')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open review' }));
  await tick(20);
  expect(screen.getByTitle('Fieldwork review')).toBeTruthy();
  unmount();
  await tick(1500);
  expect(outputRequests).toBe(1);
  client.clear();
});

test('an open review closes once, even while the run list is still refreshing', async () => {
  vi.useFakeTimers();
  let listReads = 0;
  let closes = 0;
  vi.stubGlobal('fetch', async (input: string) => {
    if (input.endsWith('/open'))
      return Response.json({
        review: { url: 'http://127.0.0.1:53122/#cap=fixture' },
      });
    if (input.endsWith('/close')) {
      closes++;
      return Response.json({ success: true });
    }
    expect(input).toMatch(/\/review-project\/runs$/);
    // Only the first read answers, so the refresh after opening stays pending.
    if (++listReads > 1) return new Promise<Response>(() => {});
    return Response.json({
      runs: [
        {
          id: 'run-1',
          name: 'Vendor renewal',
          proposalCount: 1,
          createdAt: '2026-01-01T00:00:00Z',
          open: false,
        },
      ],
    });
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <FieldworkReview />
    </QueryClientProvider>,
  );
  const tick = () => act(() => vi.advanceTimersByTimeAsync(20));
  await tick();
  await tick();
  const button = (name: string) =>
    screen.getByRole<HTMLButtonElement>('button', { name });
  expect(screen.queryByRole('button', { name: 'Close review' })).toBeNull();

  expect(
    screen.getByRole('button', { name: /^Vendor renewal\s*1 item · / }),
  ).toBeTruthy();
  button('Open review').focus();
  fireEvent.click(button('Open review'));
  await tick();
  expect(listReads).toBe(2);
  expect(screen.getByTitle('Fieldwork review')).toBeTruthy();
  // Nothing competes with the open review, and focus is not lost with the
  // button that opened it.
  expect(screen.queryByRole('button', { name: 'Open review' })).toBeNull();
  expect(button('Close review').className).toContain('secondary');
  expect(document.activeElement?.textContent).toBe('Vendor renewal');

  fireEvent.click(button('Close review'));
  await tick();
  expect(closes).toBe(1);
  expect(screen.queryByTitle('Fieldwork review')).toBeNull();

  // Leaving a review that is still open closes it.
  fireEvent.click(button('Open review'));
  await tick();
  expect(screen.getByTitle('Fieldwork review')).toBeTruthy();
  expect(closes).toBe(1);
  unmount();
  await tick();
  expect(closes).toBe(2);
  client.clear();
});

test('one outcome shows at a time, and a refused read gives its reason', async () => {
  vi.useFakeTimers();
  const newer = 'This review was saved by a newer version of Fieldwork.';
  const run = {
    id: 'run-1',
    proposalCount: 1,
    createdAt: '2026-01-01T00:00:00Z',
    open: false,
  };
  let runs: (typeof run)[] = [];
  let refuse = true;
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/open') && !refuse)
      return Response.json({
        review: { url: 'http://127.0.0.1:53122/#cap=fixture' },
      });
    if (input.endsWith('/open') || input.endsWith('/reviewed-output'))
      return Response.json({ success: false, error: newer }, { status: 409 });
    if (input.endsWith('/close')) return Response.json({ success: true });
    expect(input).toMatch(/\/review-project\/runs$/);
    if (init?.method !== 'POST') return Response.json({ runs });
    runs = [run];
    return Response.json({ run }, { status: 201 });
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <FieldworkReview />
    </QueryClientProvider>,
  );
  const tick = () => act(() => vi.advanceTimersByTimeAsync(20));
  await tick();
  fireEvent.click(screen.getByRole('button', { name: 'Start review' }));
  await tick();
  await tick();
  // Each card keeps one line for what it has to say; none comes or goes.
  const lines = () => document.querySelectorAll('.fieldwork-review__message');
  expect(lines()).toHaveLength(3);
  const reviewCard = screen
    .getByRole('button', { name: 'Open review' })
    .closest('section');
  const line = () => reviewCard?.querySelector('[role="status"]');
  const first = line();
  expect(first?.textContent).toBe('✓Review created. Open it when ready.');

  fireEvent.click(screen.getByRole('button', { name: 'Open review' }));
  await tick();
  // The same lasting region says it, so a screen reader hears the change.
  expect(line()?.textContent).toBe(`!${newer}`);
  expect(line()).toBe(first);
  expect(screen.queryByText(/^Review created/)).toBeNull();

  fireEvent.click(
    screen.getByRole('button', { name: 'Check reviewed output' }),
  );
  await tick();
  expect(line()?.textContent).toBe(`!${newer}`);

  refuse = false;
  fireEvent.click(screen.getByRole('button', { name: 'Open review' }));
  await tick();
  expect(screen.getByTitle('Fieldwork review')).toBeTruthy();
  expect(line()?.textContent).toBe('Reviewed output has not been checked.');
  expect(lines()).toHaveLength(3);
  client.clear();
});

test('a review opens in the current theme and an open one follows a change', async () => {
  document.documentElement.dataset.theme = 'light';
  const opened: unknown[] = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    if (input.endsWith('/open')) {
      opened.push(JSON.parse(String(init?.body)));
      return Response.json({
        review: { url: 'http://127.0.0.1:53122/#cap=fixture' },
      });
    }
    return Response.json({
      runs: [
        {
          id: 'run-1',
          proposalCount: 1,
          createdAt: '2026-01-01T00:00:00Z',
          open: false,
        },
      ],
    });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FieldworkReview />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Open review' }));
  const frame = await screen.findByTitle<HTMLIFrameElement>('Fieldwork review');
  expect(opened).toEqual([{ theme: 'light' }]);

  const sent = vi.fn();
  Object.defineProperty(frame, 'contentWindow', {
    value: { postMessage: sent },
  });
  // Nothing is posted into a frame that has not loaded the review yet.
  await act(async () => {
    document.documentElement.dataset.theme = 'dark';
  });
  expect(sent).not.toHaveBeenCalled();
  fireEvent.load(frame);
  await act(async () => {
    document.documentElement.dataset.theme = 'light';
  });
  expect(sent.mock.calls).toEqual(
    ['dark', 'light'].map((theme) => [
      { kind: 'FieldworkHostTheme', theme },
      'http://127.0.0.1:53122',
    ]),
  );
  expect(screen.getByTitle('Fieldwork review')).toBe(frame);
  delete document.documentElement.dataset.theme;
});
