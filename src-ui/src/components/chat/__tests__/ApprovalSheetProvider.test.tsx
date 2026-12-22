// @vitest-environment jsdom

import { AUTOMATION_CHAT_HELD_REASON } from '@kontourai/station-contracts/automation';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import type { Notification } from '@kontourai/station-contracts/notification';
import { ENGINE_APPROVAL_DECISIONS } from '@kontourai/station-contracts/provider';
import {
  approvalDecisions,
  approvalNotificationActions,
} from '@kontourai/station-shared/input-request';
import { SESSION_ALL_GRANT_LABEL } from '@kontourai/station-shared/tool-request-preview';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { render as renderOperate } from '../../../../../packages/cli/src/commands/operate/render';
import {
  initialState,
  reduce,
} from '../../../../../packages/cli/src/commands/operate/state';
import { buildApprovalsRespondCommand } from '../../../../../packages/cli/src/commands/session-client';
import { restoreApprovalDecisions } from '../../../../../src-server/services/orchestration/approval-choices';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { toastStore } from '../../../contexts/ToastContext';
import { raiseRequestOpenedToast } from '../../../hooks/orchestration/approvalHandlers';
import { forgetSettledRequests } from '../../../hooks/orchestration/heldDuringCatchUp';
import type { PendingApprovalRequest } from '../../../hooks/orchestration/pendingRequestRows';
import { unansweredApprovalRequests } from '../../../hooks/orchestration/pendingRequestRows';
import { AttentionCard } from '../../attention/AttentionCard';
import { AutomationChatHeldContext } from '../../conversation/ConversationConnectionContext';
import { REVEAL_APPROVAL_EVENT } from '../../status/approvalReveal';
import { ApprovalSheetProvider } from '../ApprovalSheetProvider';
import { ToolCallDisplay } from '../ToolCallDisplay';

const transport = vi.hoisted(() => ({ resolve: vi.fn(), inspect: vi.fn() }));
vi.mock('@kontourai/station-sdk', () => ({
  resolveOrchestrationRequest: transport.resolve,
  inspectAttentionRequest: transport.inspect,
  useAcknowledgeAttentionItemMutation: () => ({ isPending: false }),
  useDismissNotificationMutation: () => ({ isPending: false }),
  useNotificationActionMutation: () => ({ isPending: false }),
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../contexts/ApiBaseContext')
  >()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useIsMobile')>()),
  useIsMobile: () => true,
}));
afterEach(() => {
  cleanup();
  forgetSettledRequests();
});

const fixtureChoices = (
  canAllow = true,
  sessionGrantLabel?: string,
  allGrantLabel?: string,
): AllowedApprovalDecision[] =>
  approvalDecisions({
    canAllow,
    sessionGrantLabel,
    allGrantLabel,
    includeCancel: true,
  }).map((choice) =>
    choice.decision === 'acceptForSession' && !choice.sessionGrantScope
      ? { ...choice, bulkToolGrant: true }
      : choice,
  );

function request(id: string): PendingApprovalRequest {
  return {
    type: 'tool-invocation',
    toolName: 'Bash',
    args: { command: `echo ${id}\nprintf done` },
    needsApproval: true,
    state: 'awaiting-approval',
    approvalId: id,
    allowedDecisions: fixtureChoices(),
    approvalThreadId: 'approval-sheet-thread',
    approvalEventId: `event-${id}`,
  };
}

describe('the conversation approval sheet', () => {
  test('#6861: Allow all never answers for a project’s Claude settings file', async () => {
    const file: PendingApprovalRequest = {
      ...request('file'),
      toolName: 'Claude settings file',
      args: { file: '/repo/.claude/settings.json' },
    };
    const calls = [request('one'), request('two')];
    const approve = vi.fn<
      React.ComponentProps<typeof ApprovalSheetProvider>['onApprove']
    >(async () => 'answered' as const);
    render(
      <ApprovalSheetProvider
        requests={[file, ...calls]}
        onApprove={approve}
        reviewInPlace
      >
        <ToolCallDisplay
          toolCall={calls[0]!}
          onApprove={(choice) => approve(calls[0]!, choice)}
        />
      </ApprovalSheetProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Review all/ }));
    const sheet = within(await screen.findByRole('dialog'));
    fireEvent.click(sheet.getByRole('button', { name: 'Allow all 2 once' }));
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
    expect(approve.mock.calls.map(([answered]) => answered.approvalId)).toEqual(
      ['one', 'two'],
    );
  });

  test.each([
    ['Deny', 'deny'],
    ['Allow once', 'once'],
    ['Allow all Bash commands for this session', 'trust'],
    ['Allow everything for this session', 'trust-all'],
  ] as const)('answers in place on a phone with %s', async (label, action) => {
    const pending: PendingApprovalRequest = {
      ...request(`inline-${action}`),
      approvalToolName: 'Bash',
      allowedDecisions: fixtureChoices(
        true,
        'Allow all Bash commands for this session',
        SESSION_ALL_GRANT_LABEL,
      ),
    };
    const approve = vi.fn<
      React.ComponentProps<typeof ApprovalSheetProvider>['onApprove']
    >(async () => 'answered' as const);
    render(
      <ApprovalSheetProvider
        requests={[pending]}
        onApprove={approve}
        reviewInPlace
      >
        <ToolCallDisplay
          toolCall={pending}
          onApprove={(choice) => approve(pending, choice)}
        />
      </ApprovalSheetProvider>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    if (action === 'deny' || action === 'once') {
      fireEvent.click(await screen.findByRole('button', { name: label }));
    } else {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Allow for this session' }),
      );
      fireEvent.click(await screen.findByRole('menuitem', { name: label }));
    }
    await waitFor(() =>
      expect(approve.mock.calls).toEqual([[pending, action]]),
    );
  });

  test('keeps approvals that arrive during Review all unchecked', async () => {
    const first = request('seen-one');
    const second = request('seen-two');
    const arrival = { ...request('unseen-three'), toolName: 'Write' };
    const approve = vi.fn<
      React.ComponentProps<typeof ApprovalSheetProvider>['onApprove']
    >(async () => 'answered' as const);
    const tree = (requests: PendingApprovalRequest[]) => (
      <ApprovalSheetProvider
        requests={requests}
        onApprove={approve}
        reviewInPlace
      >
        <ToolCallDisplay
          toolCall={first}
          onApprove={(action) => approve(first, action)}
        />
      </ApprovalSheetProvider>
    );
    const mounted = render(tree([first, second]));
    fireEvent.click(
      await screen.findByRole('button', { name: '1 of 2 · Review all' }),
    );
    await screen.findByRole('dialog');
    mounted.rerender(tree([first, second, arrival]));
    const sheet = within(
      await screen.findByRole('dialog', { name: 'Approvals (3)' }),
    );
    expect(sheet.getByText('New')).toBeTruthy();
    const checkbox = sheet.getByRole('checkbox', {
      name: 'Include Write in Allow all',
    });
    expect((checkbox as HTMLInputElement).checked).toBe(false);
    fireEvent.click(checkbox);
    expect(
      sheet.getByRole('button', { name: 'Allow all 3 once' }),
    ).toBeTruthy();
    fireEvent.click(checkbox);
    fireEvent.click(
      sheet.getByRole('button', { name: 'Allow selected (2) once' }),
    );
    await waitFor(() =>
      expect(approve.mock.calls).toEqual([
        [first, 'once'],
        [second, 'once'],
      ]),
    );
  });

  test('counts only bulk-safe approvals and keeps question and spilled requests out of bulk', async () => {
    const first = request('eligible-first');
    const second = request('eligible-second');
    const questions = [
      'AskUserQuestion',
      'ExitPlanMode',
      'cursor/ask_question',
    ].map((toolName, index) => ({
      ...request(`question-${index}`),
      toolName,
      approvalToolName: toolName,
    }));
    const spilled = {
      ...request('spilled'),
      approvalContentEvent: {
        provider: 'claude',
        method: 'request.opened',
        eventId: 'event-spilled',
        threadId: 'approval-sheet-thread',
        createdAt: '2026-12-10T12:00:00Z',
        requestId: 'spilled',
        requestType: 'permission',
        title: 'Allow Bash',
        payload: { toolName: 'Bash' },
      } as const,
    };
    const approve = vi.fn<
      React.ComponentProps<typeof ApprovalSheetProvider>['onApprove']
    >(async () => 'answered' as const);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ApprovalSheetProvider
          requests={[...questions, spilled, first, second]}
          onApprove={approve}
          reviewInPlace
        >
          <ToolCallDisplay
            toolCall={first}
            onApprove={(action) => approve(first, action)}
          />
        </ApprovalSheetProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: '1 of 2 · Review all' }),
    );
    const sheet = within(
      await screen.findByRole('dialog', { name: 'Approvals (2)' }),
    );
    expect(sheet.getAllByRole('checkbox')).toHaveLength(2);
    fireEvent.click(sheet.getByRole('button', { name: 'Allow all 2 once' }));
    await waitFor(() =>
      expect(approve.mock.calls).toEqual([
        [first, 'once'],
        [second, 'once'],
      ]),
    );
  });

  test('leaves an in-flight denial out of Review all before its transport replies', async () => {
    const requests = [
      'denied-inline',
      'bulk-remaining-1',
      'bulk-remaining-2',
    ].map(request);
    const apiBase = 'http://approval-review.test';
    const {
      answerOrchestrationRequest,
      inspectApprovalAnswer,
      forgetApprovalAnswer,
    } = await import('../../../hooks/orchestration/answerRequest');
    transport.inspect
      .mockReset()
      .mockResolvedValue({ state: 'open', canRespond: true });
    transport.resolve
      .mockReset()
      .mockImplementation((query) =>
        query.decision === 'decline'
          ? new Promise(() => {})
          : Promise.resolve({}),
      );
    const approve = vi.fn<
      React.ComponentProps<typeof ApprovalSheetProvider>['onApprove']
    >((target, action) =>
      answerOrchestrationRequest(apiBase, {
        threadId: target.approvalThreadId!,
        requestId: target.approvalId!,
        requestEventId: target.approvalEventId!,
        decision: action === 'deny' ? 'decline' : 'accept',
      }),
    );
    try {
      render(
        <ApprovalSheetProvider
          apiBase={apiBase}
          requests={requests}
          onCheck={(target) =>
            inspectApprovalAnswer(apiBase, {
              threadId: target.approvalThreadId!,
              requestId: target.approvalId!,
              requestEventId: target.approvalEventId!,
            })
          }
          onApprove={approve}
          reviewInPlace
        >
          <ToolCallDisplay
            toolCall={requests[0]}
            onApprove={(action) =>
              approve(requests[0], action === 'deny' ? 'deny' : 'once')
            }
          />
        </ApprovalSheetProvider>,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: '1 of 3 · Review all' }),
        );
      });
      const sheet = within(await screen.findByRole('dialog'));
      expect(transport.inspect).toHaveBeenCalledWith(
        apiBase,
        expect.objectContaining({ requestId: 'denied-inline' }),
        expect.anything(),
      );
      fireEvent.click(sheet.getByRole('button', { name: 'Allow all 2 once' }));
      await waitFor(() =>
        expect(approve.mock.calls).toEqual([
          [requests[0], 'deny'],
          [requests[1], 'once'],
          [requests[2], 'once'],
        ]),
      );
    } finally {
      for (const target of requests)
        forgetApprovalAnswer(target.approvalThreadId!, target.approvalId!);
    }
  });

  test.each(['same', 'different', 'unpublished'] as const)(
    'offers a published session-wide grant only for a single thread (%s)',
    async (thread) => {
      const first: PendingApprovalRequest = {
        ...request(`session-scope-first-${thread}`),
        approvalAllGrant: true,
        allowedDecisions: fixtureChoices(
          true,
          'Allow all Bash commands for this session',
          thread === 'unpublished' ? undefined : SESSION_ALL_GRANT_LABEL,
        ),
      };
      const second = {
        ...request(`session-scope-second-${thread}`),
        approvalThreadId:
          thread === 'different' ? 'other-thread' : first.approvalThreadId,
        allowedDecisions: fixtureChoices(
          true,
          'Allow all Bash commands for this session',
        ),
      };
      const approve = vi.fn<
        React.ComponentProps<typeof ApprovalSheetProvider>['onApprove']
      >(async () => 'already-settled' as const);
      render(
        <ApprovalSheetProvider
          requests={[first, second]}
          onApprove={approve}
          reviewInPlace
        >
          <ToolCallDisplay
            toolCall={first}
            onApprove={() => approve(first, 'once')}
          />
        </ApprovalSheetProvider>,
      );
      fireEvent.click(
        await screen.findByRole('button', { name: '1 of 2 · Review all' }),
      );
      const sheet = within(await screen.findByRole('dialog'));
      fireEvent.click(sheet.getByRole('button', { name: 'For this session' }));
      const menu = within(await screen.findByRole('menu'));
      const grant = menu.queryByRole('menuitem', {
        name: 'Allow everything for this session',
      });
      if (thread !== 'same') {
        expect(grant).toBeNull();
        return;
      }
      expect(grant).toBeTruthy();
      await act(async () => {
        fireEvent.click(grant!);
      });
      expect(approve.mock.calls).toEqual([[first, 'trust-all']]);
      expect(
        screen.getByRole('dialog', { name: 'Approvals (1)' }),
      ).toBeTruthy();
    },
  );

  test('opens all current requests together and answers only the selected request', async () => {
    const requests = [request('group-first'), request('group-second')];
    const approve = vi.fn(async () => 'answered' as const);
    render(
      <ApprovalSheetProvider requests={requests} onApprove={approve}>
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = await screen.findByRole('dialog', {
      name: 'Needs approval (2)',
    });
    expect(
      within(sheet).getByText(/^echo group-first\s+printf done$/),
    ).toBeTruthy();
    expect(
      within(sheet).getByText(/^echo group-second\s+printf done$/),
    ).toBeTruthy();
    fireEvent.click(
      (
        await waitFor(() => {
          const buttons = within(sheet).getAllByRole('button', {
            name: 'Allow once',
          });
          expect(buttons).toHaveLength(2);
          return buttons;
        })
      )[1],
    );
    await waitFor(() =>
      expect(approve).toHaveBeenCalledWith(requests[1], 'once'),
    );
    expect(approve).toHaveBeenCalledTimes(1);
    expect(
      within(sheet)
        .getAllByRole('button', { name: 'Allow once' })[0]
        .hasAttribute('disabled'),
    ).toBe(false);
  });

  // A view whose stream missed a resolution still lists the settled request.
  // Answering it got "no longer open" under live Deny / Allow once buttons,
  // and the sheet kept it as the request to answer while the one actually
  // blocking the turn was not on it.
  test('a request Station reports already settled leaves the sheet and its count, and the view catches up', async () => {
    const stale = request('settled-elsewhere');
    const open = request('still-open');
    const approve = vi.fn(async (answered: PendingApprovalRequest) =>
      answered === stale ? ('already-settled' as const) : ('answered' as const),
    );
    const settledElsewhere = vi.fn();
    render(
      <ApprovalSheetProvider
        requests={[stale, open]}
        onApprove={approve}
        onSettledElsewhere={settledElsewhere}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = await screen.findByRole('dialog', {
      name: 'Needs approval (2)',
    });
    fireEvent.click(
      (
        await waitFor(() => {
          const buttons = within(sheet).getAllByRole('button', {
            name: 'Allow once',
          });
          expect(buttons).toHaveLength(2);
          return buttons;
        })
      )[0],
    );
    await waitFor(() => expect(settledElsewhere).toHaveBeenCalledWith(stale));
    const updated = await screen.findByRole('dialog', {
      name: 'Needs approval',
    });
    expect(within(updated).queryByText(/echo settled-elsewhere/)).toBeNull();
    expect(
      within(updated).getByText(/^echo still-open\s+printf done$/),
    ).toBeTruthy();
    expect(within(updated).queryByText('Already answered.')).toBeNull();
    expect(
      within(updated)
        .getByRole('button', { name: 'Allow once' })
        .hasAttribute('disabled'),
    ).toBe(false);
  });

  test('remembers dismissal across remounts, explicitly reopens, and opens a new prompt', async () => {
    const first = request('dismissed-first');
    const approve = vi.fn(async () => 'answered' as const);
    const tree = (requests: PendingApprovalRequest[]) => (
      <ApprovalSheetProvider requests={requests} onApprove={approve}>
        <ToolCallDisplay toolCall={first} onApprove={() => approve()} />
      </ApprovalSheetProvider>
    );
    const mounted = render(tree([first]));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Close and answer later',
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    mounted.unmount();
    const remounted = render(tree([first]));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    const reopened = await screen.findByRole('dialog');
    fireEvent.click(
      within(reopened).getByRole('button', { name: 'Close and answer later' }),
    );
    window.dispatchEvent(
      new CustomEvent(REVEAL_APPROVAL_EVENT, {
        detail: {
          requestId: first.approvalId,
          threadId: first.approvalThreadId,
        },
      }),
    );
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Close and answer later',
      }),
    );
    remounted.rerender(tree([first, request('new-after-dismissal')]));
    expect(
      await screen.findByRole('dialog', { name: 'Needs approval (2)' }),
    ).toBeTruthy();
    expect(approve).not.toHaveBeenCalled();
  });

  test('keeps a sending decision and its late failure across dismissal', async () => {
    const pending = request('dismiss-while-sending');
    let rejectDecision!: (error: Error) => void;
    const approve = vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          rejectDecision = reject;
        }),
    );
    render(
      <ApprovalSheetProvider requests={[pending]} onApprove={approve}>
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent(REVEAL_APPROVAL_EVENT, {
                detail: {
                  requestId: pending.approvalId,
                  threadId: pending.approvalThreadId,
                },
              }),
            )
          }
        >
          Reopen approvals
        </button>
      </ApprovalSheetProvider>,
    );
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(
      await within(sheet).findByRole('button', { name: 'Allow once' }),
    );
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Close and answer later' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reopen approvals' }));
    expect(
      within(await screen.findByRole('dialog'))
        .getByRole('button', { name: 'Allowing…' })
        .hasAttribute('disabled'),
    ).toBe(true);
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Close and answer later' }),
    );
    rejectDecision(new Error('Connection refused'));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'A decision needs attention',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open approvals' }));
    expect(await within(sheet).findByRole('alert')).toBeTruthy();
    expect(approve).toHaveBeenCalledTimes(1);
  });

  test.each(['open', 'resolved'] as const)(
    'checking %s from the transcript updates the kept-mounted grouped card',
    async (state) => {
      const pending = request(`cross-surface-recovery-${state}`);
      const reference = {
        threadId: pending.approvalThreadId!,
        requestId: pending.approvalId!,
        requestEventId: pending.approvalEventId!,
      };
      const apiBase = 'http://cross-surface.test';
      const {
        answerOrchestrationRequest,
        inspectApprovalAnswer,
        forgetApprovalAnswer,
      } = await import('../../../hooks/orchestration/answerRequest');
      forgetApprovalAnswer(reference.threadId, reference.requestId);
      transport.resolve
        .mockReset()
        .mockRejectedValue(new TypeError('Reply lost'));
      transport.inspect
        .mockReset()
        .mockRejectedValue(new Error('Inspection unavailable'));
      const approve = () =>
        answerOrchestrationRequest(apiBase, {
          ...reference,
          decision: 'accept',
        });
      render(
        <ApprovalSheetProvider
          apiBase={apiBase}
          requests={[pending]}
          onApprove={approve}
          onCheck={() => inspectApprovalAnswer(apiBase, reference)}
        >
          <ToolCallDisplay toolCall={pending} onApprove={approve} />
        </ApprovalSheetProvider>,
      );
      const sheet = await screen.findByRole('dialog');
      fireEvent.click(
        await within(sheet).findByRole('button', { name: 'Allow once' }),
      );
      await within(sheet).findByText(/Delivery is not confirmed/);
      fireEvent.click(
        within(sheet).getByRole('button', { name: 'Close and answer later' }),
      );
      transport.inspect.mockResolvedValue(
        state === 'open'
          ? { state: 'open', canRespond: true }
          : { state: 'resolved' },
      );
      fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Check status' }),
        ).toBeNull(),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
      const reopened = await screen.findByRole('dialog');
      expect(
        within(reopened)
          .getByRole('button', { name: 'Allow once' })
          .hasAttribute('disabled'),
      ).toBe(state === 'resolved');
      if (state === 'resolved')
        expect(within(reopened).getByText('Already answered.')).toBeTruthy();
      expect(within(reopened).queryByRole('alert')).toBeNull();
      expect(transport.resolve).toHaveBeenCalledTimes(1);
      forgetApprovalAnswer(reference.threadId, reference.requestId);
    },
  );

  test.each([
    ['Allow these tools for this session', ['trust', 'trust']],
    ['Allow everything for this session', ['trust-all', 'once']],
  ] as const)(
    'applies the selected sheet requests with %s',
    async (label, actions) => {
      const requests: PendingApprovalRequest[] = [
        {
          ...request(`scope-first-${label}`),
          allowedDecisions: fixtureChoices(
            true,
            'Allow all Bash commands for this session',
            SESSION_ALL_GRANT_LABEL,
          ),
        },
        {
          ...request(`scope-second-${label}`),
          toolName: 'Read',
          allowedDecisions: fixtureChoices(true, 'Allow Read for this session'),
        },
        {
          ...request(`scope-excluded-${label}`),
          toolName: 'Write',
          allowedDecisions: fixtureChoices(
            true,
            'Allow Write for this session',
          ),
        },
      ];
      const approve = vi.fn<
        React.ComponentProps<typeof ApprovalSheetProvider>['onApprove']
      >(async () => 'answered' as const);
      render(
        <ApprovalSheetProvider
          requests={requests}
          onApprove={approve}
          reviewInPlace
        >
          <ToolCallDisplay
            toolCall={requests[0]}
            onApprove={(choice) => approve(requests[0], choice)}
          />
        </ApprovalSheetProvider>,
      );
      fireEvent.click(
        await screen.findByRole('button', { name: '1 of 3 · Review all' }),
      );
      const sheet = await screen.findByRole('dialog', {
        name: 'Approvals (3)',
      });
      fireEvent.click(
        within(sheet).getByRole('checkbox', {
          name: 'Include Write in Allow all',
        }),
      );
      expect(
        within(sheet).getByRole('button', { name: 'Allow selected (2) once' }),
      ).toBeTruthy();
      fireEvent.click(
        within(sheet).getByRole('button', { name: 'For this session' }),
      );
      fireEvent.click(await screen.findByRole('menuitem', { name: label }));
      await waitFor(() =>
        expect(approve.mock.calls).toEqual([
          [requests[0], actions[0]],
          [requests[1], actions[1]],
        ]),
      );
    },
  );

  // Seen live: after a reconnect, nine requests answered 24 minutes earlier
  // still filled the sheet, each "no longer open" only once answered again.
  test('opening the sheet asks Station about each request and drops the settled ones', async () => {
    const stale = request('opened-stale');
    const live = request('opened-live');
    const check = vi.fn(async (asked: PendingApprovalRequest) =>
      asked === stale ? ('already-settled' as const) : ('pending' as const),
    );
    render(
      <ApprovalSheetProvider
        requests={[stale, live]}
        onApprove={vi.fn(async () => 'answered' as const)}
        onCheck={check}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = await screen.findByRole('dialog', {
      name: 'Needs approval',
    });
    expect(check).toHaveBeenCalledTimes(2);
    expect(within(sheet).queryByText(/echo opened-stale/)).toBeNull();
    expect(
      within(sheet).getByText(/^echo opened-live\s+printf done$/),
    ).toBeTruthy();
  });

  test('a failed check never hides a request', async () => {
    render(
      <ApprovalSheetProvider
        requests={[request('check-fails'), request('check-fails-2')]}
        onApprove={vi.fn(async () => 'answered' as const)}
        onCheck={vi.fn(async () => {
          throw new Error('offline');
        })}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    expect(
      await screen.findByRole('dialog', { name: 'Needs approval (2)' }),
    ).toBeTruthy();
  });

  test('Allow all answers every listed approval once, and per session from its menu', async () => {
    const requests = ['bulk-a', 'bulk-b', 'bulk-c'].map((id) => ({
      ...request(id),
      allowedDecisions: fixtureChoices(
        true,
        'Allow all Bash commands for this session',
      ),
    }));
    const approve = vi.fn(async () => 'answered' as const);
    render(
      <ApprovalSheetProvider requests={requests} onApprove={approve}>
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = await screen.findByRole('dialog', {
      name: 'Needs approval (3)',
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Allow all (3)' }),
    );
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(3));
    for (const listed of requests)
      expect(approve).toHaveBeenCalledWith(listed, 'once');

    approve.mockClear();
    fireEvent.click(
      within(sheet).getByRole('button', {
        name: 'More ways to allow every request',
      }),
    );
    fireEvent.click(
      await screen.findByRole('menuitem', {
        name: 'Allow these tools for this session',
      }),
    );
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(3));
    for (const listed of requests)
      expect(approve).toHaveBeenCalledWith(listed, 'trust');
  });

  test('the phone bulk menu omits session approval if one listed request requires one call', async () => {
    const requests = [
      {
        ...request('mixed-session'),
        allowedDecisions: fixtureChoices(
          true,
          'Allow all Bash commands for this session',
        ),
      },
      { ...request('mixed-single'), approvalSessionGrant: 'none' as const },
    ];
    const approve = vi.fn(async () => 'answered' as const);
    render(
      <ApprovalSheetProvider requests={requests} onApprove={approve}>
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = within(
      await screen.findByRole('dialog', { name: 'Needs approval (2)' }),
    );
    expect(
      sheet.queryByRole('button', { name: 'More ways to allow every request' }),
    ).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: 'Allow all (2)' }));
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
    for (const listed of requests)
      expect(approve).toHaveBeenCalledWith(listed, 'once');
  });

  test('the phone bulk menu offers only one-time approval for a mixed Kiro and Claude queue', async () => {
    const requests = unansweredApprovalRequests(
      [],
      [
        {
          method: 'request.opened',
          provider: 'acp',
          requestType: 'approval',
          threadId: 'mixed-kiro',
          requestId: 'kiro-explicit',
          eventId: 'kiro-opened',
          createdAt: '2026-12-09T00:00:00.000Z',
          title: 'Kiro wants to write a file',
          allowedDecisions: fixtureChoices(),
          payload: {
            toolName: 'fs_write',
            toolKind: 'edit',
            rawInput: { path: 'fixture.txt' },
            requiresUserInteraction: true,
            singleCallApproval: true,
          },
        },
        {
          method: 'request.opened',
          provider: 'claude',
          requestType: 'approval',
          threadId: 'mixed-claude',
          requestId: 'claude-tool',
          eventId: 'claude-opened',
          createdAt: '2026-12-09T00:00:00.000Z',
          title: 'Claude wants to run Bash',
          allowedDecisions: fixtureChoices(
            true,
            'Allow all Bash commands for this session',
          ),
          payload: { toolName: 'Bash', toolInput: { command: 'echo fixture' } },
        },
      ],
    );
    const approve = vi.fn(async () => 'answered' as const);
    render(
      <ApprovalSheetProvider requests={requests} onApprove={approve}>
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = within(
      await screen.findByRole('dialog', { name: 'Needs approval (2)' }),
    );
    expect(
      sheet.queryByRole('button', { name: 'More ways to allow every request' }),
    ).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: 'Allow all (2)' }));
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(2));
    expect(approve.mock.calls).toEqual(
      requests.map((request) => [request, 'once']),
    );
  });

  test('one refused answer does not stop Allow all', async () => {
    const requests = [request('bulk-refused'), request('bulk-after')];
    const approve = vi.fn(async (answered: PendingApprovalRequest) => {
      if (answered === requests[0]) throw new Error('refused');
      return 'answered' as const;
    });
    render(
      <ApprovalSheetProvider requests={requests} onApprove={approve}>
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Allow all (2)',
      }),
    );
    await waitFor(() =>
      expect(approve).toHaveBeenCalledWith(requests[1], 'once'),
    );
  });

  test('a single request offers no Allow all', async () => {
    render(
      <ApprovalSheetProvider
        requests={[request('bulk-single')]}
        onApprove={vi.fn(async () => 'answered' as const)}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = await screen.findByRole('dialog');
    expect(
      within(sheet).queryByRole('button', { name: /Allow all/ }),
    ).toBeNull();
  });

  // A reconnect replays missed events one at a time: requests opened and
  // resolved in the gap ran the count up and back down.
  test('holds what it shows while the stream catches up, then follows it', async () => {
    const first = request('held-first');
    const tree = (requests: PendingApprovalRequest[], catchingUp: boolean) => (
      <ApprovalSheetProvider
        requests={requests}
        catchingUp={catchingUp}
        onApprove={vi.fn(async () => 'answered' as const)}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>
    );
    // The first connection catches up and finishes: nothing is held then.
    const mounted = render(tree([], true));
    mounted.rerender(tree([first], true));
    mounted.rerender(tree([first], false));
    await screen.findByRole('dialog', { name: 'Needs approval' });
    // A reconnect replays the gap: what was shown stays put.
    mounted.rerender(
      tree([first, request('replayed-1'), request('replayed-2')], true),
    );
    expect(screen.getByRole('dialog', { name: 'Needs approval' })).toBeTruthy();
    mounted.rerender(tree([first], true));
    mounted.rerender(tree([first, request('after-replay')], false));
    expect(
      await screen.findByRole('dialog', { name: 'Needs approval (2)' }),
    ).toBeTruthy();
  });

  // The first connection also replays before it is caught up; holding then
  // hid what was already waiting (the pill and the sheet showed nothing).
  test('the first connection does not hold: requests show while it catches up', async () => {
    const tree = (requests: PendingApprovalRequest[]) => (
      <ApprovalSheetProvider
        requests={requests}
        catchingUp
        onApprove={vi.fn(async () => 'answered' as const)}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>
    );
    // The view mounts empty, then the first replay brings the requests in.
    const mounted = render(tree([]));
    mounted.rerender(tree([request('first-load-a'), request('first-load-b')]));
    // Well inside the hold's 5 s cap: a held list would still be empty here.
    expect(
      await screen.findByRole(
        'dialog',
        { name: 'Needs approval (2)' },
        { timeout: 1_000 },
      ),
    ).toBeTruthy();
  });

  // The live stream starts "unknown", turns "receiving" on its first frame,
  // and a stream that never reports catching up stays there. That is not a
  // reconnect: what arrives must show (the e2e smoke's live-emit shape).
  test('a stream that starts receiving after idle, never caught up, does not hold', async () => {
    const tree = (requests: PendingApprovalRequest[], catchingUp: boolean) => (
      <ApprovalSheetProvider
        requests={requests}
        catchingUp={catchingUp}
        onApprove={vi.fn(async () => 'answered' as const)}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>
    );
    const mounted = render(tree([], false));
    mounted.rerender(tree([], true));
    mounted.rerender(tree([request('live-1'), request('live-2')], true));
    expect(
      await screen.findByRole(
        'dialog',
        { name: 'Needs approval (2)' },
        { timeout: 1_000 },
      ),
    ).toBeTruthy();
  });

  test('a failed check is not retried on every render, only on the next opening', async () => {
    const check = vi.fn(async () => {
      throw new Error('offline');
    });
    const tree = (requests: PendingApprovalRequest[]) => (
      <ApprovalSheetProvider
        requests={requests}
        onApprove={vi.fn(async () => 'answered' as const)}
        onCheck={check}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>
    );
    const first = request('retry-once');
    const mounted = render(tree([first]));
    await screen.findByRole('dialog');
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 3; i++) mounted.rerender(tree([first]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(check).toHaveBeenCalledTimes(1);
  });

  describe('each choice in the sheet sends its own action', () => {
    const PREFIX = 'Allow "echo *" for this session';
    const WHOLE = 'Allow all Bash commands for this session';
    const BROWSER_TOOL =
      'Allow all station-browser.browser_click calls for this session';
    const BROWSER_SERVER = 'Allow the Station browser for this session';
    /** A Bash ask offering the prefix and whole-tool grants, as projected. */
    const bashAsk = (): PendingApprovalRequest => ({
      ...request('sheet-bash'),
      approvalToolName: 'Bash',
      allowedDecisions: approvalDecisions({
        sessionGrantLabel: WHOLE,
        ruleGrantLabel: PREFIX,
      }),
    });
    /** An authentic Station browser call, as projected. */
    const browserCall = (): PendingApprovalRequest => ({
      ...request('sheet-browser'),
      toolName: 'mcp__station-browser__browser_click',
      args: { ref: 'e1' },
      approvalToolName: 'mcp__station-browser__browser_click',
      allowedDecisions: approvalDecisions({
        sessionGrantLabel: BROWSER_TOOL,
        serverGrantLabel: BROWSER_SERVER,
      }),
    });

    test.each([
      ['Deny', 'deny', bashAsk],
      ['Allow once', 'once', bashAsk],
      [PREFIX, 'trust-rule', bashAsk],
      [WHOLE, 'trust', bashAsk],
      [BROWSER_TOOL, 'trust', browserCall],
      [BROWSER_SERVER, 'trust-server', browserCall],
    ] as const)('"%s" sends %s', async (label, action, make) => {
      const pending = make();
      const approve = vi.fn(async () => 'answered' as const);
      render(
        <ApprovalSheetProvider requests={[pending]} onApprove={approve}>
          <span>Conversation</span>
        </ApprovalSheetProvider>,
      );
      const sheet = await screen.findByRole('dialog');
      if (action === 'deny' || action === 'once') {
        fireEvent.click(
          await within(sheet).findByRole('button', { name: label }),
        );
      } else {
        fireEvent.click(
          await within(sheet).findByRole('button', {
            name: 'Allow for this session',
          }),
        );
        fireEvent.click(await screen.findByRole('menuitem', { name: label }));
      }
      await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
      expect(approve).toHaveBeenCalledWith(pending, action);
    });

    test('Escape closes the grant menu only: the sheet stays open and focus returns to the trigger', async () => {
      render(
        <ApprovalSheetProvider
          requests={[bashAsk()]}
          onApprove={vi.fn(async () => 'answered' as const)}
        >
          <span>Conversation</span>
        </ApprovalSheetProvider>,
      );
      const sheet = await screen.findByRole('dialog');
      const trigger = await within(sheet).findByRole('button', {
        name: 'Allow for this session',
      });
      fireEvent.click(trigger);
      const [first] = await screen.findAllByRole('menuitem');
      first.focus();
      fireEvent.keyDown(first, { key: 'Escape' });
      expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
      expect(screen.getByRole('dialog')).toBe(sheet);
      expect(document.activeElement).toBe(trigger);
    });

    test('a grant the request did not offer is not in the menu', async () => {
      render(
        <ApprovalSheetProvider
          requests={[
            { ...bashAsk(), allowedDecisions: fixtureChoices(true, WHOLE) },
          ]}
          onApprove={vi.fn(async () => 'answered' as const)}
        >
          <span>Conversation</span>
        </ApprovalSheetProvider>,
      );
      const sheet = await screen.findByRole('dialog');
      fireEvent.click(
        await within(sheet).findByRole('button', {
          name: 'Allow for this session',
        }),
      );
      const items = await screen.findAllByRole('menuitem');
      expect(items.map((item) => item.textContent)).toEqual([WHOLE]);
    });
  });

  test('leaves both decisions available after a transport failure with safe recovery copy', async () => {
    const approve = vi.fn(async () => {
      throw Object.assign(new Error('Station host could not be resolved.'), {
        code: 'transport_dns',
      });
    });
    render(
      <ApprovalSheetProvider
        requests={[request('refused')]}
        onApprove={approve}
      >
        <span>Conversation</span>
      </ApprovalSheetProvider>,
    );
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(
      await within(sheet).findByRole('button', { name: 'Allow once' }),
    );
    const error = await within(sheet).findByRole('alert');
    expect(error.textContent).toContain(
      'Could not reach Station. Check the connection, then try again.',
    );
    expect(error.textContent).not.toContain(
      'Station host could not be resolved',
    );
    expect(within(error).queryByText('Details')).toBeNull();
    expect(
      within(sheet)
        .getByRole('button', { name: 'Allow once' })
        .hasAttribute('disabled'),
    ).toBe(false);
    expect(
      within(sheet)
        .getByRole('button', { name: 'Deny' })
        .hasAttribute('disabled'),
    ).toBe(false);
  });
});

// #5869: on a phone, a chat an automation rule started says so
// inside the sheet where its approvals are answered, once.
describe('the approval sheet in a held chat', () => {
  const renderSheet = (held: boolean, ids: string[]) =>
    render(
      <AutomationChatHeldContext.Provider
        value={held ? AUTOMATION_CHAT_HELD_REASON : undefined}
      >
        <ApprovalSheetProvider
          requests={ids.map(request)}
          onApprove={vi.fn(async () => 'answered' as const)}
        >
          <span>Conversation</span>
        </ApprovalSheetProvider>
      </AutomationChatHeldContext.Provider>,
    );

  test.each([
    ['one request', ['held-single']],
    ['several requests', ['held-first', 'held-second']],
  ])('with %s, the sheet shows the marker once', async (_label, ids) => {
    renderSheet(true, ids);
    const sheet = await screen.findByRole('dialog');
    await within(sheet).findAllByTestId('automation-chat-marker');
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    const markers = within(sheet).getAllByTestId('automation-chat-marker');
    expect(markers).toHaveLength(1);
    expect(markers[0]?.textContent).toBe(
      'Automation chatThis chat is part of an automation rule’s run, so its work stays here.',
    );
  });

  test('a chat that is not held shows none in the sheet', async () => {
    renderSheet(false, ['plain-first', 'plain-second']);
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).queryByTestId('automation-chat-marker')).toBeNull();
  });
});

const approvalSurfaces = [
  'app prompt',
  'phone bulk menu',
  'app toast',
  'terminal prompt',
  'station operate',
  'inbox',
] as const;

// Expected response behavior, independent of the declaration lookup.
const engineCases = [
  ['acp', true, 'tool'],
  ['kiro', true, 'tool'],
  ['bedrock', true, false],
  ['claude', true, 'tool'],
  ['codex', true, 'tool'],
  ['copilot-sdk', true, false],
  ['muse', true, 'tool'],
  ['ollama', false, false],
  ['opencode', true, 'tool'],
  ['remote-task', false, false],
  ['station-agent', true, false],
] as const;

test('every declared engine has a surface-matrix row', () => {
  const engines = engineCases.map(([provider]) => provider).sort();
  expect(Object.keys(ENGINE_APPROVAL_DECISIONS).sort()).toEqual(engines);
  for (const [provider, once, session] of engineCases)
    expect(ENGINE_APPROVAL_DECISIONS[provider]).toEqual({
      once,
      session,
      always: false,
    });
});

interface ApprovalMatrixCase {
  provider: string;
  kind: string;
  once: boolean;
  session: boolean;
  payload: Record<string, unknown> & { toolName?: string };
  unknown?: true;
  /** Also offers "Allow everything for this session" where a surface lists each session choice. */
  all?: true;
}

const command = { toolName: 'Bash', toolInput: { command: 'echo fixture' } };
const requestCases: ApprovalMatrixCase[] = engineCases.flatMap(
  ([provider, once, session]) => [
    {
      provider,
      kind: 'one-call',
      once,
      session: false,
      payload: { ...command, singleCallApproval: true },
    },
    {
      provider,
      kind: 'session-eligible',
      once,
      session: Boolean(session),
      payload: command,
    },
    {
      provider,
      kind: 'without-once',
      once: false,
      session: false,
      payload: { ...command, approvalOnceUnavailable: true },
    },
  ],
);
requestCases.push(
  {
    provider: 'acp',
    kind: 'governed OpenCode edit',
    once: true,
    // The ACP adapter keeps it as the session's edit grant (#3924).
    session: true,
    all: true,
    payload: {
      approvalDecisionEngine: 'opencode',
      toolName: 'edit',
      toolKind: 'edit',
      rawInput: { filepath: 'notes.md' },
      sessionGrantAll: true,
    },
  },
  {
    provider: 'acp',
    kind: 'older governed OpenCode edit without an engine marker',
    once: true,
    session: false,
    payload: {
      toolName: 'edit',
      toolKind: 'edit',
      rawInput: { filepath: 'notes.md' },
      sessionGrantAll: true,
    },
  },
  {
    provider: 'acp',
    kind: 'OpenCode command identified by the ACP adapter',
    once: true,
    session: true,
    all: true,
    payload: {
      ...command,
      approvalDecisionEngine: 'opencode',
      sessionGrantAll: true,
    },
  },
  {
    provider: 'copilot-sdk',
    kind: 'outside-workspace write',
    once: true,
    session: false,
    payload: { toolName: 'write', toolInput: { path: '../notes.md' } },
  },
  {
    provider: 'codex',
    kind: 'data-required MCP request',
    once: false,
    session: false,
    payload: {
      toolName: 'request_details',
      serverName: 'fixture',
      requestedSchema: {
        type: 'object',
        properties: { reason: { type: 'string' } },
        required: ['reason'],
      },
    },
  },
  {
    provider: 'codex',
    kind: 'restored URL-mode MCP request',
    once: false,
    session: false,
    payload: {
      serverName: 'fixture',
      mode: 'url',
      url: 'https://fixture.example/continue',
      elicitationId: 'fixture-elicitation',
    },
  },
  {
    provider: 'codex',
    kind: 'older paired observation without choices',
    once: false,
    session: false,
    payload: { toolName: 'Bash' },
    unknown: true,
  },
  {
    provider: 'station-agent',
    kind: 'durable tool request',
    once: true,
    session: false,
    payload: { toolName: 'fixture_write', toolInput: { file: 'notes.md' } },
  },
);

test.each(
  approvalSurfaces.flatMap((surface) =>
    requestCases.map((request) => ({ surface, ...request })),
  ),
)(
  '$surface offers the shared choices for a $kind $provider approval',
  async ({ surface, provider, once, session, kind, payload, unknown, all }) => {
    const stored: import('@kontourai/station-contracts/runtime-events').RequestOpenedEvent =
      {
        method: 'request.opened',
        eventId: 'matrix-event',
        threadId: 'matrix-thread',
        requestId: 'matrix-request',
        requestType: 'approval',
        provider,
        title: 'Review request',
        createdAt: '2026-12-09T00:00:00.000Z',
        payload,
      } as const;
    const published = unknown ? stored : restoreApprovalDecisions(stored);
    if (published.method !== 'request.opened')
      throw new Error('Expected an opening');
    // A consumer may receive only the choices; presentation fields can be
    // compacted independently of the host's approval contract.
    const event = { ...published, payload: { toolName: 'Bash' } };
    const terminal =
      surface === 'terminal prompt' || surface === 'station operate';
    const bulk = surface === 'phone bulk menu';
    const expected = [
      ...(once ? ['accept'] : []),
      ...(session ? ['acceptForSession'] : []),
      // The command line and operate name each decision once.
      ...(session && all && !bulk && !terminal ? ['acceptForSession'] : []),
      ...(terminal && !unknown ? ['cancel'] : []),
      ...(bulk || unknown ? [] : ['decline']),
    ];
    const wireDecision = (label: string) => {
      if (label === 'Deny') return 'decline';
      if (label === 'Allow once' || label === 'Allow all (2)') return 'accept';
      if (
        label === 'Allow these tools for this session' ||
        event.allowedDecisions?.some(
          (choice) =>
            choice.decision === 'acceptForSession' && choice.label === label,
        )
      )
        return 'acceptForSession';
      return label;
    };

    let offered: string[];
    switch (surface) {
      case 'app prompt':
      case 'phone bulk menu': {
        const count = bulk ? 2 : 1;
        const requests = unansweredApprovalRequests(
          [],
          Array.from({ length: count }, (_, index) => ({
            ...event,
            requestId: `matrix-${kind}-${index}`,
            eventId: `matrix-opened-${index}`,
          })),
        );
        render(
          <ApprovalSheetProvider
            requests={requests}
            onApprove={async () => 'answered'}
          >
            <span>Conversation</span>
          </ApprovalSheetProvider>,
        );
        const sheet = within(await screen.findByRole('dialog'));
        if (unknown) {
          await waitFor(() =>
            expect(sheet.getAllByRole('link', { name: 'Open' })).toHaveLength(
              count,
            ),
          );
        } else if (!bulk) {
          await sheet.findAllByRole('button', { name: /^(Allow once|Deny)$/ });
        }
        const menu = sheet.queryByRole('button', {
          name: bulk
            ? 'More ways to allow every request'
            : 'Allow for this session',
        });
        if (menu) fireEvent.click(menu);
        const choices = sheet.queryAllByRole('button', {
          name: bulk ? /^Allow all/ : /^(Allow once|Deny)$/,
        });
        offered = [...choices, ...screen.queryAllByRole('menuitem')].map(
          (button) => wireDecision(button.textContent ?? ''),
        );
        break;
      }
      case 'app toast': {
        const shown = vi
          .spyOn(toastStore, 'showToolApproval')
          .mockReturnValue('matrix-toast');
        activeChatsStore.initChat(event.threadId);
        try {
          raiseRequestOpenedToast('http://station.test', event);
          expect(shown).toHaveBeenCalledTimes(1);
          const labels = shown.mock.calls[0][0].actions.map(
            ({ label }) => label,
          );
          if (unknown) expect(labels).toEqual(['Open']);
          offered = labels
            .filter((label) => label !== 'Open')
            .map(wireDecision);
        } finally {
          activeChatsStore.removeChat(event.threadId);
          shown.mockRestore();
        }
        break;
      }
      case 'terminal prompt': {
        const hint = buildApprovalsRespondCommand(
          event.threadId,
          event.requestId,
          event,
        );
        const decisions = [
          ...new Set(
            (event.allowedDecisions ?? []).map(({ decision }) => decision),
          ),
        ];
        expect(hint).toBe(
          unknown
            ? 'Open the request in Station.'
            : `station approvals respond matrix-thread matrix-request <${decisions.join('|')}>`,
        );
        offered = unknown
          ? []
          : (hint.match(/<([^>]+)>$/)?.[1] ?? '').split('|');
        break;
      }
      case 'station operate': {
        const state = initialState({ focusedThreadId: event.threadId });
        const footer =
          renderOperate(reduce(state, { type: 'event', event })).at(-1) ?? '';
        if (unknown) expect(footer).toContain('Open the request in Station.');
        const keys = {
          a: 'accept',
          s: 'acceptForSession',
          d: 'decline',
          x: 'cancel',
        };
        offered = Object.entries(keys).flatMap(([key, decision]) =>
          footer.includes(`  ${key}:`) ? [decision] : [],
        );
        break;
      }
      case 'inbox': {
        const notification: Notification = {
          id: 'matrix-notification',
          source: 'approval-inbox',
          category: 'approval',
          title: event.title,
          priority: 'high',
          status: 'delivered',
          createdAt: event.createdAt,
          updatedAt: event.createdAt,
          actions: approvalNotificationActions(),
          metadata: {
            link: '/?chat=matrix-thread',
            allowedDecisions: event.allowedDecisions,
          },
        };
        render(
          <QueryClientProvider client={new QueryClient()}>
            <AttentionCard
              item={{
                id: 'matrix-approval',
                kind: 'approval',
                source: {
                  notificationId: notification.id,
                  notificationSource: notification.source,
                },
                title: notification.title,
                createdAt: notification.createdAt,
                updatedAt: notification.updatedAt,
                actions: notification.actions ?? [],
                allowedDecisions: event.allowedDecisions,
                openHref: '/?chat=matrix-thread',
              }}
            />
          </QueryClientProvider>,
        );
        offered = screen
          .queryAllByRole('button', { name: /^(Allow|Deny)/ })
          .map((button) => wireDecision(button.textContent ?? ''));
        break;
      }
    }
    expect(offered.sort()).toEqual(expected.sort());
  },
);
