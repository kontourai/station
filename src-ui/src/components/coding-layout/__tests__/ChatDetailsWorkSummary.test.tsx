/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ChatDetailsWorkSummary } from '../ChatDetailsInspectorBlocks';

// No pull requests are linked: the line is made of what Details holds.
vi.mock(
  '../../pull-requests/useConversationPullRequestLinks',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('../../pull-requests/useConversationPullRequestLinks')
    >()),
    useConversationPullRequestLinks: () => ({
      links: { data: { links: [] }, isLoading: false, isError: false },
    }),
  }),
);

type Props = ComponentProps<typeof ChatDetailsWorkSummary>;

afterEach(cleanup);

/**
 * Work's folded line says what is in Work, from what Details already holds,
 * so "Chat inventory" can one day give way to it (owner's row, 2026-12-23).
 * A chat without this Station's account scope reads no pull requests.
 */
function summary(details: Partial<Props['details']>) {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDetailsWorkSummary
        data={{ conversationId: 'conversation-1' } as Props['data']}
        details={
          {
            backgroundTasksRunning: 0,
            gitStatus: undefined,
            ...details,
          } as Props['details']
        }
      />
    </QueryClientProvider>,
  );
  return container.textContent;
}

test('the folded line names the changed files and running tasks', () => {
  expect(
    summary({
      gitStatus: {
        isRepo: true,
        branch: 'feature/parser',
        changes: [' M a.ts', ' M b.ts', '?? c.ts', ' M d.ts'],
      } as Props['details']['gitStatus'],
      backgroundTasksRunning: 1,
    }),
  ).toBe('4 files changed · 1 task running');
});

test('one file reads as one', () => {
  expect(
    summary({
      gitStatus: {
        isRepo: true,
        branch: 'main',
        changes: [' M a.ts'],
      } as Props['details']['gitStatus'],
    }),
  ).toBe('1 file changed');
});

test('nothing in Work leaves the line empty', () => {
  expect(summary({})).toBe('');
});
