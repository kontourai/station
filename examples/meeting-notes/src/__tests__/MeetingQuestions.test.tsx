/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { MeetingQuestions } from '../MeetingQuestions';

const invoke = vi.fn();
let enabled = false;
vi.mock('@kontourai/station-sdk', () => ({
  invokeAgent: (...args: unknown[]) => invoke(...args),
  usePluginSettingsQuery: () => ({
    data: { values: { meetingAssistant: enabled } },
  }),
  useKnowledgeRecordQuery: () => ({
    data: {
      id: 'raw',
      category: 'meeting-transcript',
      body: 'Opening remarks.\n\n[1:02] Alex: Ship on Thursday.',
    },
  }),
}));

test('rejects an invalid citation and quotes the selected line directly from the loaded transcript', async () => {
  const client = new QueryClient();
  const form = (id: string) => (
    <QueryClientProvider client={client}>
      <MeetingQuestions rootId="root" recordId={id} />
    </QueryClientProvider>
  );
  const view = render(form('raw'));
  expect(screen.queryByRole('textbox')).toBeNull();
  enabled = true;
  view.rerender(form('other'));
  expect(screen.queryByRole('textbox')).toBeNull();
  view.rerender(form('raw'));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'When?' } });
  invoke.mockResolvedValueOnce({
    response: {
      type: 'object',
      properties: { answer: 'Friday', sourceLine: 3 },
    },
  });
  fireEvent.click(screen.getByRole('button'));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'No matching quote',
  );
  expect(screen.queryByText('Friday')).toBeNull();
  invoke.mockResolvedValueOnce({
    response: {
      answer: 'Thursday',
      sourceLine: 2,
      quote: 'The model paraphrased this.',
    },
  });
  fireEvent.click(screen.getByRole('button'));
  expect((await screen.findByRole('status')).textContent).toContain(
    '[1:02] Alex: Ship on Thursday.',
  );
  expect(screen.queryByText('The model paraphrased this.')).toBeNull();
  invoke.mockResolvedValueOnce({
    response: { answer: 'No evidence', sourceLine: 0 },
  });
  fireEvent.click(screen.getByRole('button'));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'No matching quote',
  );
  expect(screen.queryByText('No evidence')).toBeNull();
  expect(JSON.parse(invoke.mock.calls[1][1])).toEqual({
    question: 'When?',
    transcript: [
      { sourceLine: 1, text: 'Opening remarks.' },
      { sourceLine: 2, text: '[1:02] Alex: Ship on Thursday.' },
    ],
  });
});
