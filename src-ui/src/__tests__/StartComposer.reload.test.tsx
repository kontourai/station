/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { StartComposer } from '../components/chat-start/StartComposer';
import { closeWindowForTests, keepText } from '../lib/kept-text';
import { reloadWouldLose } from '../lib/reload-loses';

const client = new QueryClient();
type Props = React.ComponentProps<typeof StartComposer>;
const box = (given: Partial<Props>) => (
  <QueryClientProvider client={client}>
    <StartComposer
      {...({
        prompt: '',
        onPromptChange: () => {},
        agent: { status: 'ready', agent: { slug: 'station', name: 'Station' } },
        project: { status: 'ready', label: '' },
        canStart: false,
        checking: true,
        pending: false,
        onStart: () => {},
        onOpenAgents: () => {},
        ...given,
      } as unknown as Props)}
    />
  </QueryClientProvider>
);
const files = (list: File[]) => ({
  list,
  onAdd: () => {},
  onRemove: () => {},
});
afterEach(() => {
  cleanup();
  closeWindowForTests();
  localStorage.clear();
});

test('an empty box, and a page without one, lose nothing', () => {
  expect(reloadWouldLose()).toEqual([]);
  render(box({ files: files([]) }));
  expect(reloadWouldLose()).toEqual([]);
});

test('a text is lost until it is kept, and again once it reads differently', () => {
  const page = render(box({ prompt: 'List the free berths' }));
  expect(reloadWouldLose()).toEqual(['text']);
  keepText('env=here|person=ada', 'home', {
    text: 'List the free berths',
    files: [],
  });
  expect(reloadWouldLose()).toEqual([]);
  page.rerender(box({ prompt: 'List the free berths and prices' }));
  expect(reloadWouldLose()).toEqual(['text']);
  page.unmount();
  expect(reloadWouldLose()).toEqual([]);
});

test('chosen files are lost, also when the text is kept', () => {
  keepText('env=here|person=ada', 'home', { text: 'Look at it', files: [] });
  render(
    box({
      prompt: 'Look at it',
      files: files([new File(['x'], 'berths.txt')]),
    }),
  );
  expect(reloadWouldLose()).toEqual(['files']);
});

test('a Start that waits is lost', () => {
  keepText('env=here|person=ada', 'home', { text: 'Go', files: [] });
  render(box({ prompt: 'Go' }));
  fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
  expect(reloadWouldLose()).toEqual(['start']);
});
