/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { markHomeStartPainted } from '../app-shell/after-home-paint';
import { StartComposer } from '../components/chat-start/StartComposer';

// The network went away before this part was there.
vi.mock('../components/chat-start/KeptStartNotice', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});
afterEach(cleanup);

test('without its late part the box still says that it waits, with Cancel, and shows no failure', async () => {
  markHomeStartPainted();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const onStart = vi.fn();
  const box = (ready: boolean) => (
    <QueryClientProvider client={new QueryClient()}>
      <StartComposer
        prompt="List the free berths"
        onPromptChange={() => {}}
        agent={{ status: 'loading' }}
        onOpenAgents={() => {}}
        project={{ status: 'loading' }}
        onOpenProject={() => {}}
        canStart={ready}
        checking={!ready}
        pending={false}
        onStart={onStart}
      />
    </QueryClientProvider>
  );
  const view = render(box(false));
  fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
  expect(
    await screen.findByText('Starts when Station is ready', undefined, {
      timeout: 5_000,
    }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  await act(() => new Promise((done) => setTimeout(done, 200)));
  expect(screen.queryByText(/Couldn't load/)).toBeNull();
  view.rerender(box(true));
  expect(onStart).toHaveBeenCalledOnce();
  expect(screen.queryByText('Starts when Station is ready')).toBeNull();
});
