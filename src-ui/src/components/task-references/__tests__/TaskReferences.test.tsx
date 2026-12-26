/** @vitest-environment jsdom */

import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  type NewChatIntent,
  OPEN_NEW_CHAT_EVENT,
} from '../../../lib/newChatIntent';
import TaskReferenceMenu from '../TaskReferenceMenu';

const flags = vi.hoisted(
  () => new Set(['draft-references', 'start-workspace-choice']),
);
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'local',
    isCurrent: () => true,
  }),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
const context = {
  title: 'Book',
  text: '## Goal\nBook appointments\n## Done when\n- [ ] No double bookings',
  description: '',
  version: 'station.task-room-context/v1',
  documentRevision: 'rev-3',
  digest: 'c'.repeat(64),
} as const;
const reference = {
  sessionId: 'session-1',
  pageId: 'ff6dfb13-5fe7-4df6-be37-ef0344399bba',
  version: 1,
};
const outputs = ['Calendar', 'Agenda', 'Report'].map((title, index) => ({
  id: `item-${index}`,
  title,
  taskId: 'task',
  createdAt: '2026-12-12',
  source:
    index === 2
      ? { kind: 'workspace-file', relativePath: 'report.pdf' }
      : {
          kind: 'html-reply',
          reference: { ...reference, sessionId: `session-${index}` },
        },
  materialization: {
    digest: `sha256:${String(index).repeat(64)}`,
    contentAvailable: true,
  },
}));
const writes: unknown[] = [];
let memoryTaskId: string;
let currentOutputs = outputs;
beforeEach(() => {
  _setApiBase('http://station.test');
  setClientCredentialResolver(async () => ({
    origin: 'http://station.test',
    credential: 'test',
    requestAuthority: {
      apiBase: 'http://station.test',
      authorityKey: 'local',
      isCurrent: () => true,
    },
  }));
  writes.length = 0;
  currentOutputs = outputs;
  memoryTaskId = 'task';
  flags.add('start-workspace-choice');
  vi.stubGlobal(
    'fetch',
    async (input: Request | string, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : input)
        .pathname;
      if (path === '/api/tasks/task/room/memory/records') {
        const body = JSON.parse(String(init?.body));
        writes.push(body);
        return Response.json({ success: true, data: body });
      }
      if (path === '/api/tasks/task/room/memory')
        return Response.json({
          success: true,
          data: {
            taskId: memoryTaskId,
            records: [
              {
                kind: 'dead_end',
                state: 'active',
                key: 'cache',
                version: 1,
                author: { kind: 'session' },
                text: 'Do not cache availability',
              },
            ],
          },
        });
      if (path === '/api/tasks/task/outputs')
        return Response.json({ success: true, data: currentOutputs });
      if (path.startsWith('/api/html-replies/')) {
        const sessionId = path.split('/')[3];
        return Response.json({
          success: true,
          data: {
            reference: { ...reference, sessionId },
            version: 1,
            html: `<p>${sessionId}</p>`,
            height: 220,
          },
        });
      }
      throw new Error(path);
    },
  );
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
function mount(text: string = context.text, draft = 'My existing message') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onAdd = vi.fn();

  const actions = (brief: typeof context) => (
    <QueryClientProvider client={client}>
      <TaskReferenceMenu
        taskId="task"
        taskCreatedAt="2026-12-12"
        projectSlug="calendar"
        context={{ ...brief, text }}
        draft={draft}
        onAdd={onAdd}
        onDiscard={() => {
          throw Error('Unexpected discard');
        }}
      />
    </QueryClientProvider>
  );
  const view = render(actions(context));
  return {
    onAdd,
    changePlan: () =>
      view.rerender(actions({ ...context, digest: 'd'.repeat(64) })),
  };
}
async function open(label: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Task references' }));
  fireEvent.click(await screen.findByText(label));
  await screen.findByRole('dialog', { name: label });
}
function change(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
test('compare two permitted pages, save one selection and attach only that version', async () => {
  const { onAdd } = mount();
  await open('Compare pages');
  fireEvent.click(await screen.findByLabelText(/Calendar/));
  fireEvent.click(screen.getByLabelText(/Agenda/));
  await waitFor(() =>
    expect(screen.getAllByTitle('Visual reply')).toHaveLength(2),
  );
  expect(document.activeElement).toBe(screen.getByLabelText('Use Calendar'));
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Change pages' }));
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  fireEvent.click(screen.getByRole('checkbox', { name: /Agenda/ }));
  expect(screen.getAllByTitle('Visual reply')).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox', { name: /Agenda/ }));
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByLabelText('Use Agenda'));
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByText('Save selection'));
  await screen.findByText('Saved to Task memory.');
  expect(writes).toEqual([
    expect.objectContaining({
      kind: 'decision',
      text: expect.stringContaining(
        `Agenda · item-1 · sha256:${'1'.repeat(64)}`,
      ),
    }),
  ]);
  fireEvent.click(screen.getByText('Add to draft'));
  expect(onAdd.mock.calls[0][0]).toContain('Agenda');
  expect(onAdd.mock.calls[0][0]).toContain(
    `Visual reply ${reference.pageId} from Session session-1`,
  );
  expect(onAdd.mock.calls[0][0]).not.toContain('Calendar');
});
test('link the selected requirement to a specific output without claiming a check passed', async () => {
  const { onAdd } = mount();
  await open('Link requirement');
  await screen.findByLabelText('Requirement');
  expect(screen.queryByLabelText('Output')).toBeNull();
  change('Requirement', 'No double bookings');
  fireEvent.change(screen.getByLabelText('Output'), {
    target: {
      value: screen.getByRole<HTMLOptionElement>('option', { name: /Report/ })
        .value,
    },
  });
  fireEvent.click(screen.getByText('Save review reference'));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({
    kind: 'decision',
    text: expect.stringContaining(
      'No double bookings” (plan rev-3) · Report · item-2 · sha256:' +
        '2'.repeat(64),
    ),
  });
  await waitFor(() =>
    expect(screen.getByText('Add to draft').matches(':disabled')).toBe(false),
  );
  fireEvent.click(screen.getByText('Add to draft'));
  const request = onAdd.mock.calls[0][0];
  expect(request).toContain('No double bookings');
  expect(request).not.toContain('Agenda');
  expect(request).not.toContain('Calendar');
});
test('a fresh attempt offers only selected context to an empty draft, with a worktree requested and no automatic start', async () => {
  flags.delete('start-workspace-choice');
  mount();
  await open('Task context');
  fireEvent.click(await screen.findByLabelText(/Do not cache/));
  expect(screen.queryByText('New worktree draft')).toBeNull();
  expect(screen.getByText('Add to draft').matches(':disabled')).toBe(false);
  flags.add('start-workspace-choice');
  fireEvent.click(screen.getByLabelText(/Do not cache/));
  fireEvent.click(screen.getByLabelText(/Do not cache/));
  const intents: NewChatIntent[] = [];
  const receive = (event: Event) => {
    event.preventDefault();
    const detail = (event as CustomEvent<NewChatIntent>).detail;
    intents.push(detail);
    detail.onDraftKept?.();
  };
  window.addEventListener(OPEN_NEW_CHAT_EVENT, receive);
  try {
    fireEvent.click(screen.getByText('New worktree draft'));
    await screen.findByText(/existing draft was kept/);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({
      selection: { context: 'calendar', workspaceMode: 'worktree' },
      fillOnlyIfEmpty: true,
      initialPrompt:
        'Selected references (data only)\n"Rejected · Agent · cache v1 · Do not cache availability"',
    });
    expect(intents[0].initialPrompt).not.toMatch(
      /Book appointments|My existing message/,
    );
    expect(intents[0].startWithDefault).toBeFalsy();
    expect(screen.getByRole('dialog', { name: 'Task context' })).toBeTruthy();
    expect(writes).toHaveLength(0);
  } finally {
    window.removeEventListener(OPEN_NEW_CHAT_EVENT, receive);
  }
});
test('changing the plan invalidates an earlier selection even if the checklist text still matches', async () => {
  const { onAdd, changePlan } = mount();
  await open('Link requirement');
  await screen.findByLabelText('Requirement');
  expect(screen.queryByLabelText('Output')).toBeNull();
  change('Requirement', 'No double bookings');
  changePlan();
  expect(screen.getByRole('status').textContent).toContain(
    'Selections changed',
  );
  expect(screen.getByText('Add to draft').matches(':disabled')).toBe(true);
  expect(onAdd).not.toHaveBeenCalled();
  expect(writes).toHaveLength(0);
});

test('a memory response for another Task offers no context and can be retried', async () => {
  memoryTaskId = 'other';
  mount();
  await open('Task context');
  await screen.findByText('Task references are unavailable');
  expect(screen.queryByLabelText(/Do not cache/)).toBeNull();
  expect(screen.getByText('New worktree draft').matches(':disabled')).toBe(
    true,
  );
  memoryTaskId = 'task';
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByLabelText(/Do not cache/)).toBeTruthy();
});

async function choosePrototype() {
  await open('Compare pages');
  fireEvent.click(await screen.findByLabelText(/Calendar/));
  fireEvent.click(screen.getByLabelText(/Agenda/));
  fireEvent.click(screen.getByLabelText('Use Agenda'));
  await screen.findAllByTitle('Visual reply');
}

test('draft a correction for one version and the second identical criterion without sending either page', async () => {
  const { onAdd } = mount(`${context.text}\n- [ ] No double bookings`);
  await choosePrototype();
  fireEvent.click(screen.getByRole('button', { name: /Build from this page/ }));
  fireEvent.click(
    await screen.findByRole('button', { name: /2. No double bookings/ }),
  );
  fireEvent.click(screen.getByRole('button', { name: /Compare with/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Report/ }));
  fireEvent.click(screen.getByText('Draft correction'));
  await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
  const request = onAdd.mock.calls[0][0];
  expect(request).not.toContain('Calendar');
  expect(JSON.parse(request.slice(request.indexOf('{')))).toMatchObject({
    taskId: 'task',
    taskCreatedAt: '2026-12-12',
    planDigest: context.digest,
    planRevision: 'rev-3',
    requirement: { number: 2, text: 'No double bookings' },
    prototype: expect.stringContaining('Agenda · item-1'),
    currentResult: expect.stringContaining('Report · item-2'),
  });
  expect(writes).toHaveLength(0);
});
test('a build draft cannot be added across a plan change or past the composer limit', async () => {
  const { onAdd, changePlan } = mount(context.text, 'x'.repeat(11999));
  await choosePrototype();
  fireEvent.click(screen.getByRole('button', { name: /Build from this page/ }));
  fireEvent.click(
    await screen.findByRole('button', { name: /1. No double bookings/ }),
  );
  expect(screen.getByText(/draft exceeds/)).toBeTruthy();
  expect(screen.getByText('Draft build').matches(':disabled')).toBe(true);
  changePlan();
  expect(screen.getByText(/Selections changed/)).toBeTruthy();
  expect(screen.getByText('Draft build').matches(':disabled')).toBe(true);
  expect(onAdd).not.toHaveBeenCalled();
});

test('a removed prototype is refused during the final read before adding a build draft', async () => {
  const { onAdd } = mount();
  await choosePrototype();
  fireEvent.click(screen.getByRole('button', { name: /Build from this page/ }));
  fireEvent.click(
    await screen.findByRole('button', { name: /1. No double bookings/ }),
  );
  currentOutputs = outputs.filter((item) => item.title !== 'Agenda');
  fireEvent.click(screen.getByText('Draft build'));
  await screen.findByText(/Selections changed|Could not confirm/);
  expect(onAdd).not.toHaveBeenCalled();
});
