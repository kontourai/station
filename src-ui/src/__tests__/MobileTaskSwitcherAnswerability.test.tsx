/**
 * @vitest-environment jsdom
 *
 * (archive#1783). `HOME_LIFECYCLE_LABELS` is shared, and this
 * sheet renders `lifecycleLabel` as RAW TEXT — so adding `'Unanswerable'` for
 * the Home row put the wire enum straight into a user-facing line here
 * ("Current · Unanswerable"), with none of the basis, while the Home row two
 * files over carried both. Same label, two answers, one of them a bare
 * adjective.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import { LIFECYCLE_HOLD_MS } from '../components/chat-dock/useHeldLifecycles';
import type { HomeWorkItem } from '../views/home/home-view-model';
import { buildOrchestrationItems } from '../views/home/home-view-model';
import { peerRecordSummary } from './fixtures/peer-delegation-record';
import { renderChatList as render } from './helpers/chat-list-providers';

// The app supplies connection authority; these isolated row tests supply the
// project catalogue used by the scope labels without starting remote reads.
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

const NOTICE =
  "Unanswerable by the serving Station (no adapter for provider 'acme') — observed by station-7f3a at 2026-08-03T12:04:03.000Z.";

function task(overrides: Partial<HomeWorkItem> = {}): HomeWorkItem {
  return {
    id: 'chat:stranded',
    kind: 'chat',
    kindLabel: 'Direct chat',
    title: 'Draft the release note',
    projectLabel: 'Station',
    agentLabel: 'Claude Code',
    modelLabel: 'Sonnet',
    lifecycleLabel: 'Unanswerable',
    unanswerableNotice: NOTICE,
    updatedAt: Date.now(),
    chatSessionId: 'stranded',
    ...overrides,
  };
}

function renderSheet(
  tasks: HomeWorkItem[],
  pending = false,
  attention?: 'answer' | 'approval',
) {
  return render(
    <MobileInboxPanel
      open
      tasks={tasks}
      workFacts={
        attention
          ? new Map(tasks.map((item) => [item.id, { attention }]))
          : undefined
      }
      pending={pending}
      activeChatSessionId={null}
      triggerRef={createRef<HTMLButtonElement>()}
      onClose={vi.fn()}
      onFocusChat={vi.fn()}
      onOpenConversation={vi.fn()}
      onOpenSession={vi.fn()}
      now={Date.now()}
    />,
  );
}

describe('MobileInboxPanel answerability basis', () => {
  // The ladder's own words, unshortened: the picker row says what the dock
  // row says for the same chat (one vocabulary, design round 2026-10).
  test.each([
    { attention: 'answer' as const, label: 'Question' },
    { attention: 'approval' as const, label: 'Needs approval' },
  ])(
    'shows $label only for its recorded attention kind',
    ({ attention, label }) => {
      renderSheet(
        [
          task({
            lifecycleLabel: 'Needs attention',
            unanswerableNotice: undefined,
          }),
        ],
        false,
        attention,
      );
      expect(
        screen.getByText(label, { selector: '.inbox-row__word' }),
      ).toBeTruthy();
    },
  );

  test('reports pending reads instead of claiming there are no chats', () => {
    renderSheet([], true);
    expect(
      screen
        .getByRole('status', { name: 'Loading chats and tasks' })
        .getAttribute('aria-busy'),
    ).toBe('true');
    expect(screen.queryByText('No chats yet')).toBeNull();
  });

  test('claims the settled empty state only after pending clears', () => {
    renderSheet([]);
    expect(screen.getByText('No chats yet')).toBeTruthy();
  });

  test('a failed read offers retry instead of claiming the list is empty', () => {
    const retry = vi.fn();
    render(
      <MobileInboxPanel
        open
        tasks={[]}
        loadError
        refresh={{ run: retry, phase: 'idle', recovering: false }}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
    expect(screen.queryByText('No chats yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  test('renders the observation, not just the label', () => {
    renderSheet([task()]);
    // The shared inbox row (archive#3312) carries the observation
    // under the shared testid — one anatomy, one hook, both hosts.
    const notice = screen.getByTestId('inbox-row-answerability').textContent;
    expect(notice).toContain("no adapter for provider 'acme'");
    expect(notice).toContain('station-7f3a');
    expect(notice).toContain('2026-08-03T12:04:03.000Z');
  });

  test('translates the label instead of leaking the wire enum', () => {
    renderSheet([task()]);
    expect(screen.getByText('Read only')).toBeTruthy();
    expect(screen.queryByText('Unanswerable')).toBeNull();
  });

  test('control: an ordinary row is untouched and unannotated', () => {
    renderSheet([
      task({
        id: 'chat:live',
        lifecycleLabel: 'Running',
        unanswerableNotice: undefined,
      }),
    ]);
    expect(screen.queryByTestId('inbox-row-answerability')).toBeNull();
    // The shared row renders ONE status line (#3043). Its word is the lane's
    // word, "Running" (never "Active"), and it appears once.
    const row = screen.getByTestId('inbox-row');
    expect(
      within(row).getByText('Working', { selector: '.inbox-row__word' }),
    ).toBeTruthy();
    expect(within(row).getAllByText('Working')).toHaveLength(1);
    expect(within(row).queryByText('Active')).toBeNull();
    expect(screen.getByRole('button', { name: /^Working/ })).toBeTruthy();
  });
});

describe('MobileInboxPanel lane-move focus', () => {
  test('a focused row that moves Running -> Idle keeps focus in the sheet', () => {
    // The move out of Running is held (useHeldLifecycles); it lands, with
    // the focus hand-off, once the hold elapses.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const props = {
        open: true,
        activeChatSessionId: null,
        visualViewportStyle: {},
        triggerRef: createRef<HTMLButtonElement>(),
        onClose: vi.fn(),
        onFocusChat: vi.fn(),
        onOpenConversation: vi.fn(),
        onOpenSession: vi.fn(),
        now: Date.now(),
      };
      const running = task({
        id: 'chat:moving',
        chatSessionId: 'moving',
        title: 'Moving row',
        lifecycleLabel: 'Running',
        unanswerableNotice: undefined,
      });
      const other = task({
        id: 'chat:other',
        chatSessionId: 'other',
        title: 'Other row',
        lifecycleLabel: 'Ready',
        unanswerableNotice: undefined,
      });
      const view = render(
        <MobileInboxPanel {...props} tasks={[running, other]} />,
      );
      const name = /^Moving row\b/;
      screen.getByRole('button', { name }).focus();
      expect(document.activeElement).toBe(screen.getByRole('button', { name }));

      view.rerender(
        <MobileInboxPanel
          {...props}
          tasks={[{ ...running, lifecycleLabel: 'Ready' }, other]}
        />,
      );
      expect(screen.getByRole('button', { name: /^Working/ })).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(LIFECYCLE_HOLD_MS);
      });
      expect(screen.queryByRole('button', { name: /^Working/ })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('button', { name }));
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * A delegated task running on a PAIRED Station: its record carries the
 * peer's agent slug and conversation id, so activating it in the switcher
 * must open its Activity detail and never rehydrate a local chat.
 */
describe('MobileInboxPanel on a paired-Station record', () => {
  test('activating it opens Activity, not a chat on the peer conversation', async () => {
    const [peerItem] = buildOrchestrationItems(
      [peerRecordSummary({ displayTitle: 'Verify on the peer' })] as never,
      [],
    );
    const onOpenConversation = vi.fn().mockResolvedValue(true);
    const onOpenSession = vi.fn();
    render(
      <MobileInboxPanel
        open
        tasks={[peerItem]}
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={onOpenConversation}
        onOpenSession={onOpenSession}
        now={Date.now()}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /^Verify on the peer/ }),
    );
    await waitFor(() =>
      expect(onOpenSession).toHaveBeenCalledWith('peer-delegation:abc'),
    );
    expect(onOpenConversation).not.toHaveBeenCalled();
  });
});
