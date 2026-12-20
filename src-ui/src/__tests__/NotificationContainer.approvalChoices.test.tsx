/**
 * @vitest-environment jsdom
 */

import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * chat-14: the approval toast, from the `request.opened` event to the answer
 * it sends. The handler builds the toast and the container draws it, both
 * real: Allow once and Deny are the only labelled buttons, every session
 * grant the request offered sits in one menu, each choice sends the decision
 * (and typed scope) it sent before, and a grant the request did not offer is
 * never shown.
 */

const navigate = vi.fn();

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  resolveOrchestrationRequest: vi.fn().mockResolvedValue(undefined),
  inspectAttentionRequest: vi.fn(),
}));

vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({
    setProject: vi.fn(),
    setLayout: vi.fn(),
    navigate,
  });
  return {
    navigationStore: {
      navigate,
      getSnapshot: () => ({ isDockOpen: false, activeChat: null }),
    },
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

vi.mock('../contexts/ToastContext', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../contexts/ToastContext')>();
  return {
    ...original,
    useToast: () => ({
      dismissToast: (id: string) => original.toastStore.dismiss(id),
      dismissAllToasts: vi.fn(),
    }),
  };
});

const { resolveOrchestrationRequest } = await import('@kontourai/station-sdk');
const { NotificationContainer } = await import(
  '../components/notifications/NotificationContainer'
);
const { activeChatsStore } = await import('../contexts/active-chats-store');
const { toastStore } = await import('../contexts/ToastContext');
const { handleRequestOpenedEvent } = await import(
  '../hooks/orchestration/approvalHandlers'
);
const { forgetApprovalAnswer } = await import(
  '../hooks/orchestration/answerRequest'
);

const MENU = 'Allow for this session';
const PREFIX = 'Allow "npm ls *" for this session';
const WHOLE_BASH = 'Allow all Bash commands for this session';
const BROWSER_TOOL =
  'Allow all station-browser.browser_click calls for this session';
const BROWSER_SERVER = 'Allow the Station browser for this session';

const bashWithPrefix = {
  payload: { toolName: 'Bash', toolInput: { command: 'npm ls react' } },
  allowedDecisions: approvalDecisions({
    sessionGrantLabel: WHOLE_BASH,
    ruleGrantLabel: PREFIX,
  }),
};
const bashWithoutPrefix = {
  payload: bashWithPrefix.payload,
  allowedDecisions: approvalDecisions({ sessionGrantLabel: WHOLE_BASH }),
};
const browserWithServerGrant = {
  payload: {
    toolName: 'mcp__station-browser__browser_click',
    toolInput: { ref: 'e1' },
  },
  allowedDecisions: approvalDecisions({
    sessionGrantLabel: BROWSER_TOOL,
    serverGrantLabel: BROWSER_SERVER,
  }),
};
const browserWithoutServerGrant = {
  payload: browserWithServerGrant.payload,
  allowedDecisions: approvalDecisions({ sessionGrantLabel: BROWSER_TOOL }),
};
const planExit = {
  payload: { toolName: 'ExitPlanMode', toolInput: { plan: 'Step 1' } },
  allowedDecisions: approvalDecisions(),
};

type PublishedApproval = Pick<
  RequestOpenedEvent,
  'payload' | 'allowedDecisions'
>;

function raise(approval: PublishedApproval, requestId = 'req-1') {
  handleRequestOpenedEvent('http://localhost:1', {
    eventId: `evt-${requestId}`,
    provider: 'claude',
    threadId: 'thread-1',
    createdAt: '2026-09-05T00:00:00.000Z',
    method: 'request.opened',
    requestId,
    requestType: 'approval',
    title: 'Allow a tool',
    ...approval,
  });
}

function openRequest(approval: PublishedApproval) {
  raise(approval);
  render(<NotificationContainer />);
  const cards = screen.getAllByTestId('toast-card');
  expect(cards).toHaveLength(1);
  return cards[0];
}

/**
 * The card's labelled decision buttons: not its dismiss control, not its
 * menu, and not the card body's own Open chat control.
 */
function labelledButtons(card: HTMLElement) {
  return within(card)
    .getAllByRole('button')
    .filter(
      (button) =>
        button.getAttribute('aria-haspopup') !== 'menu' &&
        !button.classList.contains('toast-card__dismiss') &&
        !button.classList.contains('toast-card__body'),
    )
    .map((button) => button.textContent);
}

/** The menu's items, in order; empty when the card has no menu. */
async function menuItems(card: HTMLElement) {
  const trigger = within(card).queryByRole('button', { name: MENU });
  if (!trigger) return [];
  fireEvent.click(trigger);
  const items = await screen.findAllByRole('menuitem');
  return items.map((item) => item.textContent);
}

async function choose(card: HTMLElement, label: string) {
  const button = within(card).queryByRole('button', { name: label });
  if (button) fireEvent.click(button);
  else {
    fireEvent.click(within(card).getByRole('button', { name: MENU }));
    fireEvent.click(await screen.findByRole('menuitem', { name: label }));
  }
  await vi.waitFor(() =>
    expect(resolveOrchestrationRequest).toHaveBeenCalledTimes(1),
  );
  return vi.mocked(resolveOrchestrationRequest).mock.calls[0][0];
}

describe('chat-14: the approval toast offers Allow once, Deny and one menu of session grants', () => {
  beforeEach(() => {
    // Each case answers the same request identity afresh.
    forgetApprovalAnswer('thread-1', 'req-1');
    toastStore.clear();
    toastStore.clearHistory();
    for (const id of Object.keys(activeChatsStore.getSnapshot()))
      activeChatsStore.removeChat(id);
    activeChatsStore.initChat('thread-1');
    vi.mocked(resolveOrchestrationRequest)
      .mockReset()
      .mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    act(() => toastStore.clear());
  });

  test('a published Bash prefix grant shows two labelled buttons, and the prefix and whole-tool grants in the menu', async () => {
    const card = openRequest(bashWithPrefix);
    expect(labelledButtons(card)).toEqual(['Deny', 'Allow once']);
    expect(await menuItems(card)).toEqual([PREFIX, WHOLE_BASH]);
  });

  test('a published Station browser grant shows the per-tool and browser grants in the menu', async () => {
    const card = openRequest(browserWithServerGrant);
    expect(labelledButtons(card)).toEqual(['Deny', 'Allow once']);
    expect(await menuItems(card)).toEqual([BROWSER_TOOL, BROWSER_SERVER]);
  });

  test.each([
    [
      'a whole-tool grant alone offers no prefix grant',
      bashWithoutPrefix,
      [WHOLE_BASH],
    ],
    [
      'a published browser tool grant alone offers no browser server grant',
      browserWithoutServerGrant,
      [BROWSER_TOOL],
    ],
    ['a plan exit offers no session grant, and so no menu', planExit, []],
  ] as const)('%s', async (_case, payload, grants) => {
    const card = openRequest(payload);
    expect(labelledButtons(card)).toEqual(['Deny', 'Allow once']);
    // The card body opens the chat that asked; it is not a decision.
    expect(
      within(card).getByRole('button', { name: /^Open chat/ }).classList,
    ).toContain('toast-card__body');
    expect(await menuItems(card)).toEqual(grants);
  });

  test('Deny is drawn in the danger tone, as the card and the sheet draw it', () => {
    const card = openRequest(bashWithPrefix);
    const deny = within(card).getByRole('button', { name: 'Deny' });
    expect(deny.classList.contains('button--danger')).toBe(true);
    expect(
      within(card)
        .getByRole('button', { name: 'Allow once' })
        .classList.contains('button--primary'),
    ).toBe(true);
  });

  test('a request joining the queue closes an open menu without answering anything', async () => {
    const card = openRequest(bashWithPrefix);
    fireEvent.click(within(card).getByRole('button', { name: MENU }));
    expect(await screen.findAllByRole('menuitem')).toHaveLength(2);
    act(() => raise(browserWithServerGrant, 'req-2'));
    expect(screen.getAllByTestId('toast-card')).toHaveLength(2);
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
    expect(resolveOrchestrationRequest).not.toHaveBeenCalled();
  });

  test('a request leaving the queue closes the menu and returns focus to its own trigger', async () => {
    raise(bashWithPrefix, 'req-1');
    raise(browserWithServerGrant, 'req-2');
    render(<NotificationContainer />);
    const card = screen
      .getAllByTestId('toast-card')
      .find((candidate) =>
        candidate.textContent?.includes('wants to use Bash'),
      );
    if (!card) throw new Error('no Bash card');
    const trigger = within(card).getByRole('button', { name: MENU });
    fireEvent.click(trigger);
    const [first] = await screen.findAllByRole('menuitem');
    act(() => first.focus());
    expect(document.activeElement).toBe(first);
    act(() => toastStore.dismissApprovalRequest('thread-1', 'req-2'));
    expect(screen.getAllByTestId('toast-card')).toHaveLength(1);
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
    // The same trigger, still mounted, holds focus.
    expect(trigger.isConnected).toBe(true);
    expect(document.activeElement).toBe(trigger);
    expect(resolveOrchestrationRequest).not.toHaveBeenCalled();
  });

  test('Escape closes an open menu first, keeping the queue open and focus on the trigger; the next Escape closes the queue', async () => {
    const card = openRequest(bashWithPrefix);
    const queue = screen.getByRole('button', { name: '1 pending approval' });
    fireEvent.click(queue);
    expect(queue.getAttribute('aria-expanded')).toBe('true');
    const trigger = within(card).getByRole('button', { name: MENU });
    fireEvent.click(trigger);
    const [first] = await screen.findAllByRole('menuitem');
    act(() => first.focus());
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
    expect(queue.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(queue.getAttribute('aria-expanded')).toBe('false');
    expect(resolveOrchestrationRequest).not.toHaveBeenCalled();
  });

  test("the menu's Escape is marked handled, so a listener running after it can leave it alone", async () => {
    const card = openRequest(bashWithPrefix);
    fireEvent.click(within(card).getByRole('button', { name: MENU }));
    const [first] = await screen.findAllByRole('menuitem');
    const press = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      first.dispatchEvent(press);
    });
    expect(press.defaultPrevented).toBe(true);
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
  });

  test('the queue leaves an Escape something already handled, even with no menu open', () => {
    openRequest(bashWithPrefix);
    const queue = screen.getByRole('button', { name: '1 pending approval' });
    fireEvent.click(queue);
    expect(queue.getAttribute('aria-expanded')).toBe('true');
    // Window capture runs before the queue's document listener: stands in
    // for a menu whose listener ran first and has already closed.
    const handledFirst = (event: KeyboardEvent) => event.preventDefault();
    window.addEventListener('keydown', handledFirst, true);
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    } finally {
      window.removeEventListener('keydown', handledFirst, true);
    }
    expect(queue.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(queue.getAttribute('aria-expanded')).toBe('false');
  });

  test('an outside press with a menu open closes only the menu; the next one closes the queue', async () => {
    const card = openRequest(bashWithPrefix);
    const queue = screen.getByRole('button', { name: '1 pending approval' });
    fireEvent.click(queue);
    fireEvent.click(within(card).getByRole('button', { name: MENU }));
    await screen.findAllByRole('menuitem');
    // A press outside an open menu lands on its dismiss backdrop, which is
    // portalled to the body and so outside the queue too.
    const backdrop = screen.getByRole('button', {
      name: 'Close allow for this session',
    });
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
    expect(queue.getAttribute('aria-expanded')).toBe('true');
    expect(resolveOrchestrationRequest).not.toHaveBeenCalled();
    // With no menu open, a press outside the queue closes it.
    fireEvent.pointerDown(document.body);
    expect(queue.getAttribute('aria-expanded')).toBe('false');
    expect(resolveOrchestrationRequest).not.toHaveBeenCalled();
  });

  test.each([
    ['Allow once', bashWithPrefix, 'accept', undefined],
    ['Deny', bashWithPrefix, 'decline', undefined],
    [PREFIX, bashWithPrefix, 'acceptForSession', 'rule'],
    [WHOLE_BASH, bashWithPrefix, 'acceptForSession', undefined],
    [BROWSER_TOOL, browserWithServerGrant, 'acceptForSession', undefined],
    [BROWSER_SERVER, browserWithServerGrant, 'acceptForSession', 'server'],
  ] as const)(
    '"%s" sends its own decision and scope',
    async (label, payload, decision, scope) => {
      const card = openRequest(payload);
      const sent = await choose(card, label);
      expect(sent).toMatchObject({
        threadId: 'thread-1',
        requestId: 'req-1',
        expectedRequestEventId: 'evt-req-1',
        decision,
      });
      if (scope) expect(sent.sessionGrantScope).toBe(scope);
      else expect(sent).not.toHaveProperty('sessionGrantScope');
    },
  );
});
