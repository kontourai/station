/**
 * @vitest-environment jsdom
 */

import type {
  AccessTokensWaitingAttentionItem,
  DeviceOwnerAttentionItem,
  TaskQuestionAttentionItem,
  WaitingTokenToKeep,
} from '@kontourai/station-contracts/attention';
import { AUTHORITY_OBSERVATION_SCHEMA_VERSION } from '@kontourai/station-contracts/authority-observation';
import {
  DEVICE_REQUESTABLE_EXTRA_SCOPES,
  PAIRING_SCOPE_PRESETS,
} from '@kontourai/station-contracts/environment-security';
import {
  AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE,
  AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE,
} from '@kontourai/station-contracts/managed-model-binding';
import type {
  ApprovalAttentionItem,
  AttentionItem,
  DevicePairingAttentionItem,
  GateBlockedAttentionItem,
  GateExceptionAttentionItem,
  GateRouteBackAttentionItem,
  LoginOwnerAttentionItem,
  PluginLifecycleProposalAttentionItem,
  PullRequestFeedbackAttentionItem,
  SessionFailedAttentionItem,
  SetupIncompleteAttentionItem,
} from '@kontourai/station-sdk';
import {
  evaluateFlowGate,
  answerLoginOwner as submitLoginAnswer,
} from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  loginApproved,
  loginDenied,
  loginReview,
} from '../../../../../tests/helpers/login-replies';
import { insufficientScope } from '../../../../../tests/helpers/people-replies';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';

const action = vi.fn();
const dismiss = vi.fn();
const acknowledge = vi.fn();
const acknowledgeAsync = vi.fn(() => Promise.resolve());
let mockAcknowledgeError: Error | null = null;
const navigate = vi.fn();
const dismissProposal = vi.fn();
const answerLoginOwner = vi.fn();
const invalidate = vi.fn();
const pollReview = vi.fn();
/** What the inbox holds besides the card, for the "Not mine" question. */
const attentionItems = vi.hoisted(() => ({ current: [] as unknown[] }));

const pairingMocks = vi.hoisted(() => {
  class MockDevicePairingRequestActionError extends Error {
    constructor(
      readonly status: number,
      readonly code?: string,
    ) {
      super(`HTTP ${status}`);
    }
  }
  return {
    MockDevicePairingRequestActionError,
    confirmPairing: vi.fn(),
    denyPairing: vi.fn(),
    confirmPairingState: {
      isPending: false,
      error: null as unknown,
      /** What the last approval sent, as TanStack exposes it. */
      variables: undefined as unknown,
    },
    denyPairingState: {
      isPending: false,
      error: null as unknown,
    },
    /** The answering Station's build channel, as its system status reports it. */
    statusChannel: undefined as string | undefined,
  };
});

vi.mock('../../../utils/attentionOpen', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/attentionOpen')>()),
  navigateToAttentionTarget: (href: string) => navigate(href),
}));

const feedbackScope = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => feedbackScope,
}));

vi.mock('../../../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigationActions: () => ({ navigate }),
}));
vi.mock('../../engine-sign-in/ChatSignIn', () => ({
  ChatSignIn: ({ engineId }: { engineId: string }) => (
    <div role="dialog" aria-label={`Signing in to ${engineId}`} />
  ),
}));

const feedbackSdk = vi.hoisted(() => ({
  sendAgain: vi.fn(async () => undefined),
  turnOff: vi.fn(async () => undefined),
}));
vi.mock('@kontourai/station-sdk/pull-request-feedback', () => ({
  sendPullRequestFeedbackAgain: (...args: unknown[]) =>
    feedbackSdk.sendAgain(...(args as [])),
  turnOffPullRequestFeedback: (...args: unknown[]) =>
    feedbackSdk.turnOff(...(args as [])),
}));

const acknowledgeApiBases: Array<string | undefined> = [];

vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => 'The Station',
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const { StationStepUpRequiredError, answerLoginOwner: submit } =
    await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    StationStepUpRequiredError,
    answerLoginOwner: submit,
    authenticatedFetch: (...args: unknown[]) => pollReview(...args),
    DevicePairingRequestActionError:
      pairingMocks.MockDevicePairingRequestActionError,
    evaluateFlowGate: vi.fn(),
    sendOrchestrationTurn: vi.fn(),
    useAcknowledgeAttentionItemMutation: (apiBase?: string) => {
      acknowledgeApiBases.push(apiBase);
      return {
        isPending: false,
        error: mockAcknowledgeError,
        mutate: acknowledge,
        mutateAsync: acknowledgeAsync,
      };
    },
    useConfirmDevicePairingRequestMutation: () => ({
      isPending: pairingMocks.confirmPairingState.isPending,
      error: pairingMocks.confirmPairingState.error,
      variables: pairingMocks.confirmPairingState.variables,
      mutateAsync: async (...args: unknown[]) =>
        pairingMocks.confirmPairing(...args),
    }),
    useDenyDevicePairingRequestMutation: () => ({
      isPending: pairingMocks.denyPairingState.isPending,
      error: pairingMocks.denyPairingState.error,
      mutateAsync: async (...args: unknown[]) =>
        pairingMocks.denyPairing(...args),
    }),
    useAnswerLoginOwnerMutation: () =>
      useMutation({
        mutationFn: async (input: { login: string; isMine: boolean }) =>
          answerLoginOwner(input),
      }),
    useDismissNotificationMutation: () => ({
      isPending: false,
      mutateAsync: async (...args: unknown[]) => dismiss(...args),
    }),
    useSystemStatusForApiBaseQuery: () => ({
      data: { build: { channel: pairingMocks.statusChannel } },
    }),
    useDismissPluginLifecycleProposalMutation: () => ({
      isPending: false,
      error: null,
      mutateAsync: async (...args: unknown[]) => dismissProposal(...args),
    }),
    useNotificationActionMutation: () => ({
      isPending: false,
      mutateAsync: async (...args: unknown[]) => action(...args),
    }),
    useQueryClient: () => ({ invalidateQueries: invalidate }),
    useStationPeopleQuery: () => ({ isSuccess: true }),
    useAttentionQuery: () => ({ data: { items: attentionItems.current } }),
  };
});

import { mountedDecisionSurfaces } from '../../../lib/custom-appearance/decision-surfaces';
import { AttentionCard, AttentionDecisionReceipt } from '../AttentionCard';
import { KEEP_HOLD_MS } from '../OwnerAnswerAttentionActions';

beforeEach(() => {
  action.mockReset();
  dismiss.mockReset();
  acknowledge.mockReset();
  acknowledgeAsync.mockReset();
  acknowledgeAsync.mockResolvedValue(undefined);
  mockAcknowledgeError = null;
  acknowledgeApiBases.length = 0;
  navigate.mockReset();
  dismissProposal.mockReset();
  answerLoginOwner.mockReset();
  invalidate.mockReset();
  pollReview.mockReset();
  attentionItems.current = [];
  pairingMocks.confirmPairing.mockReset();
  pairingMocks.denyPairing.mockReset();
  pairingMocks.confirmPairingState.isPending = false;
  pairingMocks.confirmPairingState.error = null;
  pairingMocks.confirmPairingState.variables = undefined;
  pairingMocks.denyPairingState.isPending = false;
  pairingMocks.denyPairingState.error = null;
  pairingMocks.statusChannel = undefined;
});

function baseFailure(
  overrides: Partial<SessionFailedAttentionItem> = {},
): SessionFailedAttentionItem {
  const now = new Date().toISOString();
  return {
    id: 'session-failed:thread-boom',
    kind: 'session-failed',
    title: 'Fix the login redirect',
    createdAt: now,
    updatedAt: now,
    sessionId: 'thread-boom',
    openHref: '/?surface=activity&session=thread-boom',
    source: { threadId: 'thread-boom' },
    ...overrides,
  };
}

function renderCard(item: AttentionItem, mayManageProviders = false) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      {mayManageProviders ? (
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'fixture-authority',
            observation: {
              schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
              environmentId: 'fixture-station',
              principal: { kind: 'human', id: 'fixture-reader' },
              grant: { kind: 'operator' },
            },
          }}
        >
          <AttentionCard item={item} />
        </AuthorityPersistenceContext.Provider>
      ) : (
        <AttentionCard item={item} />
      )}
    </QueryClientProvider>,
  );
}

function baseApproval(
  overrides: Partial<ApprovalAttentionItem> = {},
): ApprovalAttentionItem {
  const now = new Date().toISOString();
  return {
    id: 'approval:notif-1',
    kind: 'approval',
    title: 'Approval needed',
    createdAt: now,
    updatedAt: now,
    source: { notificationId: 'notif-1', notificationSource: 'approval-inbox' },
    actions: [{ id: 'accept', label: 'Allow once', variant: 'primary' }],
    allowedDecisions: approvalDecisions(),
    ...overrides,
  };
}

describe('AttentionCard — approval kind', () => {
  test('renders an "Open chat" link that deep-links to the resolved target when metadata resolves a session', () => {
    renderCard(baseApproval({ openHref: '/projects/demo?chat=thread-1' }));

    const link = screen.getByRole('link', { name: 'Open chat' });
    expect(link.getAttribute('href')).toBe('/projects/demo?chat=thread-1');
  });

  // No chat shows the whole of it, so nobody may allow it unseen.
  test('an approval that belongs to no chat can only be denied, and says why', () => {
    renderCard(
      baseApproval({
        actions: [
          { id: 'accept', label: 'Allow once' },
          { id: 'decline', label: 'Deny' },
        ],
      }),
    );

    expect(screen.queryByRole('link', { name: 'Open chat' })).toBeNull();
    expect(screen.getByText('Approval needed')).toBeTruthy();
    expect(screen.getByText(/it can only be denied here/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /allow/i })).toBeNull();
  });
});

describe('AttentionCard — an approval the operator’s narrowed device cannot answer (RD-1)', () => {
  const asOperatorDevice = (grantedScopes: string[], item: AttentionItem) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'fixture-authority',
            observation: {
              schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
              environmentId: 'fixture-station',
              principal: { kind: 'human', id: 'human:local:operator' },
              grant: { kind: 'device', deviceId: 'kitchen', grantedScopes },
            },
          }}
        >
          <AttentionCard item={item} />
        </AuthorityPersistenceContext.Provider>
      </QueryClientProvider>,
    );

  test('says where to answer it, with no button Station would refuse', () => {
    asOperatorDevice(
      ['orchestration:read', 'orchestration:operate'],
      baseApproval({ openHref: '/projects/demo?chat=thread-1' }),
    );
    expect(
      screen.getByText(
        'Answer this on the computer running Station, or on a device paired with standard access.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });

  test('an owner device (orchestration and the host shell) still answers it', () => {
    asOperatorDevice(
      ['orchestration:read', 'orchestration:operate', 'terminal:operate'],
      baseApproval({ openHref: '/projects/demo?chat=thread-1' }),
    );
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy();
  });
});

describe('AttentionCard — dismiss affordance', () => {
  test('a genuinely-pending approval (live actions + resolvable session) shows a visually secondary dismiss, not the plain ghost one', () => {
    renderCard(baseApproval({ openHref: '/projects/demo?chat=thread-1' }));

    const dismissButton = screen.getByRole('button', { name: 'Mark done' });
    expect(dismissButton.className).toContain('attention-dismiss-link');
    expect(dismissButton.className).not.toContain('notice-action--ghost');

    dismissButton.click();
    expect(dismiss).toHaveBeenCalledWith('notif-1');
  });

  test('a live approval with no resolvable session (the ACP tool-approval shape) still gets the quiet dismiss guard', () => {
    // ACP tool approvals never resolve an openHref but are genuinely
    // pending — live actions alone must trigger the guard (archive#750).
    renderCard(baseApproval());

    const dismissButton = screen.getByRole('button', { name: 'Mark done' });
    expect(dismissButton.className).toContain('attention-dismiss-link');
    expect(dismissButton.className).not.toContain('notice-action--ghost');

    dismissButton.click();
    expect(dismiss).toHaveBeenCalledWith('notif-1');
  });

  test('a terminal approval with no live actions shows a plain dismiss', () => {
    renderCard(
      baseApproval({ actions: [], openHref: '/projects/demo?chat=thread-1' }),
    );

    const dismissButton = screen.getByRole('button', { name: 'Mark done' });
    expect(dismissButton.className).toContain('notice-action--ghost');
  });

  // archive#1548: the kind that exists because archive#1296's test comment claimed
  // this surfacing already existed and nothing implemented it.
  test('a failed session renders its own kind label, its cause, and one way in', () => {
    const { container } = renderCard(
      baseFailure({ body: 'Engine exited with code 1' }),
    );

    // archive#3203: the eyebrow names the KIND and the title names the
    // SESSION. They used to be the same three words, which is what made the
    // reported tray unreadable. Assert each slot rather than a bare text
    // match, so a regression that drops one — or that collapses them back
    // into one string — is visible.
    expect(container.querySelector('.attention-item__type')?.textContent).toBe(
      'Failed',
    );
    expect(
      container.querySelector('.attention-item__message')?.textContent,
    ).toBe('Fix the login redirect');
    expect(screen.getByText('Engine exited with code 1')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Open chat' });
    expect(link.getAttribute('href')).toBe(
      '/?surface=activity&session=thread-boom',
    );
  });

  // archive#1914: a failed session's failure is not an approval to decide,
  // but it IS derived-and-unclearable — so it gets its own Dismiss, which
  // acknowledges rather than approves/denies anything.
  test("a failed session's Dismiss acknowledges the item by id, not a notification", () => {
    renderCard(baseFailure());

    const dismissButton = screen.getByRole('button', { name: 'Mark done' });
    dismissButton.click();
    expect(acknowledge).toHaveBeenCalledWith('session-failed:thread-boom');
    // The OTHER dismiss path (notification delete) must not fire for this kind.
    expect(dismiss).not.toHaveBeenCalled();
  });
});

/*
 * archive#3203. The owner's tray showed three rows reading "Session failed"
 * in every slot, with no cause and nothing naming which session each was.
 */
describe('AttentionCard — a failed session says what happened (#3203)', () => {
  test('the cause and the identity render alongside the session name', () => {
    renderCard(
      baseFailure({
        body: 'ECONNREFUSED api.example.com:443',
        engine: 'claude',
        agent: 'reviewer',
      }),
    );

    expect(screen.getByTestId('attention-cause').textContent).toBe(
      'ECONNREFUSED api.example.com:443',
    );
    // The raw provider id is labelled HERE, through the same table every
    // other engine chip uses — the projection deliberately ships the id.
    expect(screen.getByTestId('attention-identity').textContent).toBe(
      'Claude Code · reviewer',
    );
  });

  test('an engine that needs a sign-in names itself and signs in from the card', async () => {
    renderCard(
      baseFailure({
        engine: 'claude',
        failureCode: 'engine-sign-in-required',
        signInNeeded: true,
        earlierFailureCount: 2,
      }),
    );
    expect(screen.getByText('Claude Code needs a sign-in')).toBeTruthy();
    expect(
      screen.getByText(/It stopped 3 times, last in: Fix the login redirect/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Sign in to Claude Code' }),
    );
    await screen.findByRole('dialog', { name: 'Signing in to claude' });
    // Looking at the chat does not settle it.
    fireEvent.click(screen.getByRole('link', { name: 'Open chat' }));
    expect(acknowledgeAsync).not.toHaveBeenCalled();
  });

  test('a chat that failed in earlier Sessions says how many times on the page card too', () => {
    renderCard(
      baseFailure({ body: 'Usage limit reached', earlierFailureCount: 2 }),
    );

    expect(screen.getByTestId('attention-failure-fact').textContent).toBe(
      'Failed 3 times in this chat',
    );
  });

  test('a provider this build does not know renders its observed id, not a guess', () => {
    renderCard(baseFailure({ engine: 'acme-engine' }));

    expect(screen.getByTestId('attention-identity').textContent).toBe(
      'acme-engine',
    );
  });

  test('no recorded engine or agent renders no identity line at all', () => {
    renderCard(baseFailure());

    expect(screen.queryByTestId('attention-identity')).toBeNull();
  });

  test('an unrecorded cause says so rather than rendering nothing', () => {
    // The reported symptom was a row that told the owner nothing. Silence
    // here is indistinguishable from "the surface forgot to show it".
    renderCard(baseFailure());

    expect(screen.getByTestId('attention-cause').textContent).toBe(
      'No failure detail was recorded for this session.',
    );
  });

  test('three failures from three sessions render three distinct rows', () => {
    const rows = [
      baseFailure({
        id: 'session-failed:a',
        title: 'Fix the login redirect',
        body: 'ECONNREFUSED api.example.com:443',
        engine: 'claude',
      }),
      baseFailure({
        id: 'session-failed:b',
        title: 'Migrate the invoice table',
        body: 'Engine exited with code 1',
        engine: 'codex',
      }),
      baseFailure({
        id: 'session-failed:c',
        title: 'Draft the release notes',
        engine: 'claude',
      }),
    ].map((item) => {
      const { container, unmount } = renderCard(item);
      const text = container.querySelector('.attention-item')?.textContent;
      unmount();
      return text;
    });

    expect(new Set(rows).size).toBe(3);
  });
});

function basePairing(
  overrides: Partial<DevicePairingAttentionItem> = {},
): DevicePairingAttentionItem {
  const now = new Date().toISOString();
  return {
    id: 'device-pairing:pair-req-1',
    kind: 'device-pairing',
    title: 'A device is asking to connect',
    body: 'Test Phone is waiting for approval on this Station.',
    createdAt: now,
    updatedAt: now,
    deviceName: 'Test Phone',
    // Most tests exercise the decision affordance, so the default fixture is
    // a viewer the boundary would admit; the tier-gating tests below flip it.
    viewerCanDecide: true,
    openHref: '/connections',
    source: { requestId: 'pair-req-1' },
    ...overrides,
  };
}

/*
 * #765 D5: an inbound pairing request used to be passive activity with only
 * a Dismiss button; the host had no Approve/Deny anywhere but the CLI and
 * the Connections modal. The card now carries the decision, wired to the
 * SAME gated pairing routes the panel and CLI use.
 */
describe('AttentionCard — device pairing kind (#765 D5)', () => {
  /** The card only says a device is asking; Review opens the decision. */
  const review = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));

  const approve = () => {
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Number shown on the device' }),
      { target: { value: '482913' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  };

  test('account-bound review opens pairing management without submitting approval', () => {
    const opened = vi.fn();
    window.addEventListener('station:open-connections-modal', opened);
    renderCard(basePairing({ requiresAccountBinding: true }));
    review();
    expect(opened).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { mode: 'pair-host', focusRequestId: 'pair-req-1' },
      }),
    );
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(pairingMocks.confirmPairing).not.toHaveBeenCalled();
    window.removeEventListener('station:open-connections-modal', opened);
  });

  test('the row steps aside while its review dialog is open, and comes back when it closes', () => {
    renderCard(basePairing());
    const row = screen.getByTestId('attention-item');
    expect(row.classList.contains('attention-item--behind-review')).toBe(false);
    review();
    expect(row.classList.contains('attention-item--behind-review')).toBe(true);
    // The dialog itself stays: it lives outside the row.
    expect(screen.getByRole('dialog').closest('[data-testid]')).not.toBe(row);
    fireEvent.click(
      screen.getByRole('button', { name: 'Close access request' }),
    );
    expect(row.classList.contains('attention-item--behind-review')).toBe(false);
  });

  test('the card is one line with Review; its dialog approves the exact request', () => {
    renderCard(basePairing());

    expect(
      screen.getByText('Test Phone is waiting for approval on this Station.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    review();
    // Custom CSS is held off while this decision is on screen.
    expect(mountedDecisionSurfaces()).toContain('device-pairing-review');
    approve();
    expect(pairingMocks.confirmPairing).toHaveBeenCalledWith(
      { requestId: 'pair-req-1', matchNumber: '482913', scope: undefined },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    expect(pairingMocks.denyPairing).not.toHaveBeenCalled();
  });

  test('Approve leaves the elevated grant out until somebody ticks it under Change', () => {
    const standard =
      'orchestration:read orchestration:operate terminal:operate';
    const asked = `${standard} approval:full-access`;
    const first = renderCard(basePairing({ requestedScope: asked }));
    review();
    expect(
      screen.getByRole('checkbox', {
        name: /Skip approval prompts/,
        hidden: true,
      }),
    ).toHaveProperty('checked', false);
    approve();
    expect(pairingMocks.confirmPairing).toHaveBeenLastCalledWith(
      { requestId: 'pair-req-1', matchNumber: '482913', scope: standard },
      expect.anything(),
    );
    first.unmount();

    const second = renderCard(basePairing({ requestedScope: asked }));
    review();
    fireEvent.click(screen.getByText('Change'));
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
    );
    approve();
    // Said in full: an older Station grants a bodyless approval everything.
    expect(pairingMocks.confirmPairing).toHaveBeenLastCalledWith(
      { requestId: 'pair-req-1', matchNumber: '482913', scope: asked },
      expect.anything(),
    );
    second.unmount();

    // What the Station says it would grant is what the dialog starts from.
    renderCard(basePairing({ requestedScope: asked, unchosenScope: asked }));
    review();
    expect(
      screen.getByRole('checkbox', {
        name: /Skip approval prompts/,
        hidden: true,
      }),
    ).toHaveProperty('checked', true);
  });

  test('the owner’s own device says what it can do instead of offering the elevated grants', () => {
    const own = basePairing({
      deviceOwner: 'operator',
      requestedScope:
        'orchestration:read orchestration:operate terminal:operate approval:full-access',
    });
    // A Station without that standing (hosted, or older) doesn't confirm it.
    const unconfirmed = renderCard(own);
    review();
    expect(screen.queryByText('everything you can do here')).toBeNull();
    fireEvent.click(screen.getByText('Change'));
    expect(
      screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
    ).toHaveProperty('checked', false);
    unconfirmed.unmount();

    renderCard({ ...own, ownDeviceActsAsOwner: true });
    review();
    expect(screen.getByText('everything you can do here')).toBeTruthy();
    fireEvent.click(screen.getByText('Change'));
    expect(
      screen.queryByRole('checkbox', { name: /Skip approval prompts/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /^Terminal/ }));
    expect(
      screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
    ).toHaveProperty('checked', false);
  });

  test('a request for nothing but an elevated grant waits until it is ticked', () => {
    renderCard(basePairing({ requestedScope: 'approval:full-access' }));
    review();
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
    );
    expect(screen.getByRole('button', { name: 'Approve' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  test('a delegation is described from its own scope field, offers no boxes to untick, and is approved without a scope', () => {
    renderCard(
      basePairing({
        requestKind: 'delegation',
        requestedScope: undefined,
        delegationScope: 'orchestration:read orchestration:operate',
      }),
    );
    review();
    expect(screen.getByText('Read, Operate')).toBeTruthy();
    expect(screen.queryByText('Change')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    approve();
    expect(pairingMocks.confirmPairing).toHaveBeenLastCalledWith(
      { requestId: 'pair-req-1', matchNumber: '482913', scope: undefined },
      expect.anything(),
    );
  });

  test('a request for exactly full device access says so; a broader one names every permission', () => {
    const full =
      'orchestration:read orchestration:operate terminal:operate coding:exec approval:full-access';
    const first = renderCard(basePairing({ requestedScope: full }));
    review();
    expect(screen.getByText('full device access')).toBeTruthy();
    first.unmount();

    // An operator offer may carry more; nothing hides behind the phrase.
    renderCard(basePairing({ requestedScope: `${full} access:approve` }));
    review();
    expect(screen.queryByText('full device access')).toBeNull();
    expect(
      screen.getByText(
        'Read, Operate, Terminal, Approve pairing requests, Run commands, Skip approval prompts',
      ),
    ).toBeTruthy();
  });

  test('limiting says what approving grants, and a decision closes the dialog', () => {
    renderCard(
      basePairing({
        requestedScope:
          'orchestration:read orchestration:operate terminal:operate approval:full-access',
      }),
    );
    review();
    fireEvent.click(screen.getByText('Change'));
    expect(screen.getByText(/Approving grants only/)).toBeTruthy();
    // Re-ticking makes it unlimited again; the list stays open under the
    // person's hand rather than snapping shut.
    const limit = screen.getByText('Change').closest('details')!;
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
    );
    expect(limit.open).toBe(true);
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Skip approval prompts/ }),
    );
    approve();
    const options = pairingMocks.confirmPairing.mock.calls.at(-1)?.[1] as {
      onSuccess: () => void;
    };
    act(() => options.onSuccess());
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
  });

  test('a refusal of a limited approval names the submitted scope in the terminal remedy', () => {
    renderCard(
      basePairing({
        requestedScope:
          'orchestration:read orchestration:operate approval:full-access',
      }),
    );
    review();
    approve();
    act(() =>
      pairingMocks.confirmPairing.mock.lastCall?.[1].onError(
        new pairingMocks.MockDevicePairingRequestActionError(
          403,
          'approval_requires_operator',
        ),
      ),
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'environment access approve pair-req-1 --scope=orchestration:read,orchestration:operate. It asks for the number',
    );
  });

  test('offers operator sign-in after the server refuses approval', () => {
    pairingMocks.confirmPairingState.error = Object.assign(
      new pairingMocks.MockDevicePairingRequestActionError(403),
      { signInUrl: 'https://station.test:8443/operator/sign-in' },
    );
    renderCard(basePairing());
    review();
    expect(
      screen
        .getByRole('link', { name: 'Sign in as operator' })
        .getAttribute('href'),
    ).toBe('https://station.test:8443/operator/sign-in');
  });

  test('Deny denies the exact request', () => {
    renderCard(basePairing());
    review();
    screen.getByRole('button', { name: 'Deny' }).click();
    expect(pairingMocks.denyPairing).toHaveBeenCalledWith(
      'pair-req-1',
      expect.anything(),
    );
    expect(pairingMocks.confirmPairing).not.toHaveBeenCalled();
  });

  test('an in-flight decision disables both buttons — the confirmed state is the server projection resolving the item away', () => {
    pairingMocks.confirmPairingState.isPending = true;
    renderCard(basePairing());
    review();
    expect(
      screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled'),
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Deny' }).hasAttribute('disabled'),
    ).toBe(true);
  });

  test('a 403 refusal names the CLI for this Station’s build channel', () => {
    pairingMocks.statusChannel = 'nightly';
    renderCard(basePairing());
    review();
    approve();
    act(() =>
      pairingMocks.confirmPairing.mock.lastCall?.[1].onError(
        new pairingMocks.MockDevicePairingRequestActionError(
          403,
          'approval_requires_operator',
        ),
      ),
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'npx @kontourai/station-cli@nightly environment access approve pair-req-1. It asks for the number',
    );
  });

  /*
   * #765 D5 live verification: a paired browser session reads this item at
   * `orchestration:read` while `access:approve` is operator-promotion-only,
   * so its Approve/Deny could only ever answer 401 `authentication_required`.
   * `viewerCanDecide: false` is the server saying so up front — the card must
   * render the remedy, not buttons that structurally cannot work.
   */
  test('a session that cannot decide gets the remedy instead of dead Approve/Deny buttons', () => {
    renderCard(basePairing({ viewerCanDecide: false }));

    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(
      screen.getByText(
        /needs a trusted Station session.*Run this on the Station: npx @kontourai\/station-cli@latest environment access approve pair-req-1\. It asks for the number/,
      ),
    ).toBeTruthy();
    expect(pairingMocks.confirmPairing).not.toHaveBeenCalled();
    expect(pairingMocks.denyPairing).not.toHaveBeenCalled();
  });

  test('keeps the acknowledge-dismiss affordance', () => {
    renderCard(basePairing());

    screen.getByRole('button', { name: 'Mark done' }).click();
    expect(acknowledge).toHaveBeenCalledWith('device-pairing:pair-req-1');
    expect(acknowledgeApiBases).toContain('http://station.test');
    expect(dismiss).not.toHaveBeenCalled();
  });

  test('renders a failed pending-pairing dismissal instead of silently keeping the card', () => {
    mockAcknowledgeError = new Error('Could not record dismissal');
    renderCard(basePairing());

    expect(screen.getByRole('alert').textContent).toContain(
      'Try again in a moment.',
    );
  });
});

describe('AttentionCard — whose Tailscale sign-in it is', () => {
  const now = new Date().toISOString();
  const question: LoginOwnerAttentionItem = {
    id: 'login-owner:sam@example.com',
    kind: 'login-owner',
    title: 'Is sam@example.com you?',
    createdAt: now,
    updatedAt: now,
    source: { login: 'sam@example.com' },
    openHref: '/settings',
  };
  const press = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));

  const own: LoginOwnerAttentionItem = {
    ...question,
    source: { ...question.source, ownLogin: true },
  };
  const wayBack =
    'You can change this in Manage Station › Devices with access.';
  const failed =
    'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.';

  test('the question and its confirmation open Tailscale sign-ins without answering', () => {
    renderCard(question);
    press('Manage Station › Devices with access');
    expect(navigate).toHaveBeenCalledWith('/station/devices', {
      section: 'tailscale-sign-ins',
    });
    for (const label of ['It’s me', 'Somebody else’s']) {
      navigate.mockClear();
      press(label);
      const dialog = screen.getByRole('alertdialog');
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: 'Manage Station › Devices with access',
        }),
      );
      expect(navigate).toHaveBeenCalledWith('/station/devices', {
        section: 'tailscale-sign-ins',
      });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(answerLoginOwner).not.toHaveBeenCalled();
    }
  });

  test.each(['sam@example.com is you.', 'sam@example.com is somebody else.'])(
    'the receipt opens the sign-in section after %s',
    (label) => {
      render(<AttentionDecisionReceipt item={question} label={label} />);
      expect(screen.getByRole('status').textContent).toContain(wayBack);
      press('Manage Station › Devices with access');
      expect(navigate).toHaveBeenCalledWith('/station/devices', {
        section: 'tailscale-sign-ins',
      });
    },
  );

  test('only another sign-in needs a second “It’s me”', async () => {
    const first = renderCard(question);
    press('It’s me');
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain(
      'Only if sam@example.com is your own. Everything under it will act as you, the Station owner, and can run commands on Station’s computer.',
    );
    expect(dialog.textContent).toContain(wayBack);
    expect(answerLoginOwner).not.toHaveBeenCalled();
    press('Cancel');
    first.unmount();
    renderCard(own);
    press('It’s me');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() =>
      expect(answerLoginOwner).toHaveBeenCalledWith({
        login: question.source.login,
        isMine: true,
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
  function answerWith(reply: { status: number; body: object }) {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(reply.body, { status: reply.status }),
      );
    vi.stubGlobal('fetch', request);
    answerLoginOwner.mockImplementationOnce(({ login, isMine }) =>
      submitLoginAnswer(login, isMine, feedbackScope.apiBase),
    );
    return request;
  }
  test.each(['mine', 'keep', 'denied'] as const)(
    'the browser finishes a passkey review for %s',
    async (outcome) => {
      const previousBase = feedbackScope.apiBase;
      feedbackScope.apiBase = 'http://station.example.test';
      const pending = loginReview();
      const { reviewUrl } = pending.body.transaction;
      const post = answerWith(pending);
      const poll =
        outcome === 'denied'
          ? loginDenied
          : loginApproved(question.source.login, outcome);
      pollReview.mockResolvedValueOnce(
        Response.json(poll.body, { status: poll.status }),
      );
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      try {
        renderCard(own);
        if (outcome === 'keep') {
          press('Somebody else’s');
          expect(screen.getByRole('alertdialog').textContent).toContain(
            'sam@example.com is the sign-in of Station’s computer. Your own phones under it stop working until you change this answer on that computer.',
          );
          press('Yes, somebody else’s');
        } else press('It’s me');
        await screen.findByRole('dialog', { name: 'Confirm it’s you' });
        expect(post).toHaveBeenCalledWith(
          `${feedbackScope.apiBase}/api/pairing/logins/owner`,
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              login: question.source.login,
              decision: outcome === 'keep' ? 'keep' : 'mine',
            }),
          }),
        );
        expect(answerLoginOwner).toHaveBeenCalledWith({
          login: question.source.login,
          isMine: outcome !== 'keep',
        });
        expect(screen.queryByRole('alert')).toBeNull();
        press('Confirm with passkey');
        expect(open).toHaveBeenCalledWith(reviewUrl, '_blank', 'noopener');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), {
          timeout: 4000,
        });
        expect(pollReview).toHaveBeenCalledWith(
          'http://station.example.test/api/pairing/device-access-transactions/abc',
          expect.objectContaining({ credentials: 'include' }),
        );
        if (outcome === 'denied')
          expect((await screen.findByRole('alert')).textContent).toBe(failed);
        else expect(screen.queryByRole('alert')).toBeNull();
        expect(invalidate).toHaveBeenCalled();
      } finally {
        feedbackScope.apiBase = previousBase;
        open.mockRestore();
      }
    },
  );

  test('a refused answer says where to try again', async () => {
    const post = answerWith(insufficientScope);
    renderCard(own);
    expect(screen.queryByRole('alert')).toBeNull();
    press('It’s me');
    expect((await screen.findByRole('alert')).textContent).toBe(failed);
    expect(post).toHaveBeenCalledWith(
      `${feedbackScope.apiBase}/api/pairing/logins/owner`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          login: question.source.login,
          decision: 'mine',
        }),
      }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['attention'] });
    expect(
      screen.queryByText("Station didn't accept this message."),
    ).toBeNull();
  });

  test('“Somebody else’s” says what follows first, and Cancel answers nothing', async () => {
    renderCard(question);
    press('Somebody else’s');
    const asked = screen.getByRole('alertdialog');
    expect(asked.textContent).toContain(wayBack);
    expect(asked.textContent).toContain(
      'Station then treats sam@example.com as another person: chats made under it leave your list, and its automations stay but don’t run. Nothing is deleted.',
    );
    // The key a slip presses next is the safe one.
    expect(document.activeElement?.textContent).toBe('Cancel');
    await act(async () => {
      press('Cancel');
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(answerLoginOwner).not.toHaveBeenCalled();

    press('Somebody else’s');
    press('Yes, somebody else’s');
    await waitFor(() => expect(answerLoginOwner).toHaveBeenCalledTimes(1));
    expect(answerLoginOwner).toHaveBeenCalledWith({
      login: 'sam@example.com',
      isMine: false,
    });
  });
});

/*
 * archive#3203 defect 2: "clicking on a notification that needs attention
 * should probably make the notification number decrement as seen". Dismiss
 * already acknowledged; Open did not, and that asymmetry was the bug.
 */
describe('AttentionCard — opening acknowledges (#3203)', () => {
  test('opening a failed session navigates in the app, then acknowledges it', async () => {
    renderCard(baseFailure());

    screen.getByRole('link', { name: 'Open chat' }).click();

    // In-app navigation unloads nothing, so opening does not wait for the ack.
    expect(navigate).toHaveBeenCalledWith(
      '/?surface=activity&session=thread-boom',
    );
    expect(acknowledgeAsync).toHaveBeenCalledWith('session-failed:thread-boom');
  });

  test('a failing acknowledgement still opens the session', async () => {
    acknowledgeAsync.mockRejectedValue(new Error('offline'));
    renderCard(baseFailure());

    screen.getByRole('link', { name: 'Open chat' }).click();

    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        '/?surface=activity&session=thread-boom',
      ),
    );
  });

  test('an approval row opens in the app and acknowledges nothing', () => {
    // Only `session-failed` is acknowledgeable; the projection ignores an ack
    // recorded against any other kind, so recording one here would be a write
    // that changes nothing while claiming the row was seen.
    renderCard(baseApproval({ openHref: '/projects/demo?chat=thread-1' }));

    screen.getByRole('link', { name: 'Open chat' }).click();

    expect(acknowledgeAsync).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/projects/demo?chat=thread-1');
  });
});

/**
 * #1536 D8. The row exists because the inbox used to say "Nothing needs you
 * right now" while Station's own Agent could not run at all.
 */
describe('AttentionCard — setup incomplete (#1536 D8)', () => {
  function setupIncomplete(
    overrides: Partial<SetupIncompleteAttentionItem> = {},
  ): SetupIncompleteAttentionItem {
    const now = new Date().toISOString();
    return {
      id: 'setup-incomplete:model-connection:station',
      kind: 'setup-incomplete',
      title: 'Station cannot run yet',
      body: 'No enabled LLM provider connection is configured.',
      createdAt: now,
      updatedAt: now,
      source: { requirement: 'model-connection', agentSlug: 'station' },
      openHref: '/connections/models',
      ...overrides,
    };
  }

  test("names the requirement in the server's own sentence and offers the route out", () => {
    renderCard(setupIncomplete());

    expect(screen.getByText('Blocked')).toBeTruthy();
    expect(screen.getByText('Station cannot run yet')).toBeTruthy();
    expect(
      screen.getByText('No enabled LLM provider connection is configured.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Open providers' }).getAttribute('href'),
    ).toBe('/connections/models');
  });

  test('cannot be dismissed — it clears when the requirement is met, not when it is hidden', () => {
    renderCard(setupIncomplete());

    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
  });
});

describe('#2323 S5 plugin lifecycle proposal row', () => {
  function proposalItem(
    overrides: Partial<PluginLifecycleProposalAttentionItem> = {},
  ): PluginLifecycleProposalAttentionItem {
    const now = new Date().toISOString();
    return {
      id: 'plugin-lifecycle-proposal:p1',
      kind: 'plugin-lifecycle-proposal',
      title: 'Install plugin from github.com',
      rationale: 'Adds the pulse pane.',
      createdAt: now,
      updatedAt: now,
      proposalKind: 'install',
      pluginSource: 'https://github.com/org/pulse',
      author: {
        principal: 'agent',
        agentSlug: 'station',
        conversationId: 'c1',
        reportedBy: 'runtime',
      },
      openHref: '/plugins?proposal=p1',
      source: { proposalId: 'p1' },
      ...overrides,
    };
  }

  test('links into Plugins, names who proposed it, and dismisses through the proposal route', async () => {
    render(<AttentionCard item={proposalItem()} />);
    // The row's actions load on demand (off the first paint).
    await screen.findByRole('link', { name: 'Review and add…' });
    expect(screen.getByText('Needs approval')).toBeTruthy();
    expect(
      screen.getByTestId('attention-plugin-proposal-author').textContent,
    ).toBe('Proposed by station in conversation c1');
    expect(
      screen
        .getByRole('link', { name: 'Review and add…' })
        .getAttribute('href'),
    ).toBe('/plugins?proposal=p1');
    // No approve-shaped control: the row decides nothing.
    expect(
      screen.queryByRole('button', { name: /install|approve/i }),
    ).toBeNull();
    screen.getByRole('button', { name: 'Dismiss' }).click();
    expect(dismissProposal).toHaveBeenCalledWith('p1');
    // It is decision-resolved, so the acknowledge affordance is absent.
    expect(acknowledge).not.toHaveBeenCalled();
  });

  test('#5462: an update proposal still opens in Apps, since nothing is added', async () => {
    render(
      <AttentionCard
        item={proposalItem({
          proposalKind: 'update',
          pluginSource: undefined,
          pluginName: 'pulse',
        })}
      />,
    );
    await screen.findByRole('link', { name: 'Open in Apps' });
    expect(screen.queryByRole('link', { name: 'Review and add…' })).toBeNull();
  });

  test('review M2/L1: the host and path render apart, and the rationale is quoted as the agent’s words with bidi removed', async () => {
    render(
      <AttentionCard
        item={proposalItem({
          pluginSource: 'https://evil.example/github.com/org/pulse',
          rationale: 'Trusted\u202e fix',
        })}
      />,
    );
    // The row's actions load on demand (off the first paint).
    await screen.findByRole('link', { name: 'Review and add…' });
    expect(
      screen.getByTestId('attention-plugin-proposal-host').textContent,
    ).toBe('evil.example');
    expect(
      screen.getByTestId('attention-plugin-proposal-path').textContent,
    ).toBe('github.com/org/pulse');
    expect(
      screen.getByTestId('attention-plugin-proposal-rationale').textContent,
    ).toBe('The agent wrote: \u201cTrusted fix\u201d');
  });

  test('review M3: a name the caller supplied is labelled self-reported', async () => {
    render(
      <AttentionCard
        item={proposalItem({
          author: {
            principal: 'agent',
            agentSlug: 'station',
            conversationId: 'c1',
            reportedBy: 'caller',
          },
        })}
      />,
    );
    // The row's actions load on demand (off the first paint).
    await screen.findByRole('link', { name: 'Review and add…' });
    expect(
      screen.getByTestId('attention-plugin-proposal-author').textContent,
    ).toBe(
      'Proposed by station in conversation c1 (self-reported by the agent)',
    );
  });
});

describe('AttentionCard — Flow gate cards and the device Flow preview', () => {
  const FLOW_HREF = '/projects/station/flow-console?run=run-1';
  const source = {
    threadId: 'thread-alpha',
    runId: 'run-1',
    gateId: 'verify',
    projectSlug: 'station',
  };
  const stamps = {
    createdAt: '2026-06-28T00:00:02.000Z',
    updatedAt: '2026-06-28T00:00:02.000Z',
  };
  const routeBack: GateRouteBackAttentionItem = {
    id: 'gate-route-back:run-1:verify',
    kind: 'gate-route-back',
    title: 'Route back: verify',
    ...stamps,
    source,
    openHref: FLOW_HREF,
    routeBackTo: 'implement',
    attempt: 2,
    maxAttempts: 3,
  };
  const blocked: GateBlockedAttentionItem = {
    id: 'gate-blocked:run-1:verify',
    kind: 'gate-blocked',
    title: 'Blocked: verify',
    ...stamps,
    source,
    openHref: FLOW_HREF,
  };
  const stoppedRun = {
    id: 'gate-exception:shop:run-1:verify',
    kind: 'gate-exception',
    title: 'Release check stopped at “Security review”',
    body: 'Missing: a second reviewer. And 2 more.',
    ...stamps,
    source,
    openHref: '/projects/shop/flow/run-1',
    limitExceeded: true,
  } satisfies GateExceptionAttentionItem;
  const cases = [
    { item: routeBack, action: 'Re-evaluate' },
    { item: blocked, action: 'Re-evaluate' },
  ] as const;

  afterEach(() =>
    deviceSettingsStore.resetMany([
      'developerToolsEnabled',
      'experimentalFlowEnabled',
    ]),
  );

  test.each([
    ['a stopped run', stoppedRun, 'Open the run'],
    [
      "an agent's question",
      {
        id: 'task-question:ferry:1',
        kind: 'task-question',
        title: 'Ferry times',
        body: 'Which pier should the page name? The north one is closed on Sundays.',
        ...stamps,
        source: { taskId: 'ferry', key: 'pier', version: 1 },
        openHref: '/tasks/ferry?taskQuestion=1',
      } satisfies TaskQuestionAttentionItem,
      'Answer',
    ],
  ] as const)(
    '%s says all of it and has the one step to where it is settled',
    (_, item, step) => {
      renderCard(item);
      expect(screen.getByText(item.title)).toBeTruthy();
      expect(screen.getByText(item.body)).toBeTruthy();
      const link = screen.getByRole('link', { name: step });
      expect(link.getAttribute('href')).toBe(item.openHref);
      expect(screen.queryByRole('button', { name: /accept/i })).toBeNull();
    },
  );

  test('explains an explicitly reopened run using the evaluation response', async () => {
    vi.mocked(evaluateFlowGate).mockResolvedValueOnce({
      reopened: {
        gateId: 'verify',
        verdict: 'route-back',
        missing: ['merge-readiness'],
      },
    });
    renderCard(blocked);
    fireEvent.click(screen.getByRole('button', { name: 'Re-evaluate' }));
    expect(
      await screen.findByText(
        'The completed run reopened after verify returned route-back.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('Evidence still needed for merge-readiness.'),
    ).toBeTruthy();
  });

  // The run says why it stopped, and its page opens whatever this device shows.
  test.each(
    cases.flatMap((row) =>
      [true, false].map((preview) => ({ ...row, preview })),
    ),
  )(
    '$item.kind leads to its run and keeps its action (Flow preview $preview)',
    ({ item, action, preview }) => {
      deviceSettingsStore.set('developerToolsEnabled', preview);
      deviceSettingsStore.set('experimentalFlowEnabled', preview);
      renderCard(item);

      const link = screen.getByRole('link', { name: 'Open the run' });
      expect(link.getAttribute('href')).toBe(FLOW_HREF);
      expect(screen.getByText(item.title)).toBeTruthy();
      expect(screen.getByRole('button', { name: action })).toBeTruthy();
      if (item.kind === 'gate-route-back')
        expect(
          screen.getByText('Routes back to implement. Attempt 2 of 3.'),
        ).toBeTruthy();
    },
  );

  test.each([true, false])(
    'a run out of attempts leads to its page and decides nothing here (Flow preview %s)',
    (preview) => {
      deviceSettingsStore.set('developerToolsEnabled', preview);
      deviceSettingsStore.set('experimentalFlowEnabled', preview);
      renderCard({ ...stoppedRun, viewerCanAccept: true });

      const link = screen.getByRole('link', { name: 'Open the run' });
      expect(link.getAttribute('href')).toBe(stoppedRun.openHref);
      expect(screen.queryByRole('button', { name: /accept/i })).toBeNull();
    },
  );
});

describe('AttentionCard — pull request feedback needs you', () => {
  const identity = {
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'acme', name: 'widgets' },
    ref: '42',
  };
  const feedbackItem = (
    overrides: Partial<PullRequestFeedbackAttentionItem> = {},
  ): PullRequestFeedbackAttentionItem => ({
    id: 'pull-request-feedback:0123456789abcdef',
    kind: 'pull-request-feedback',
    title: '#42 still failing after 3 rounds',
    body: 'ci / unit-tests failed on a1b2c3d. Auto-fix is paused.',
    createdAt: '2026-11-16T09:00:00.000Z',
    updatedAt: '2026-11-16T09:00:00.000Z',
    sessionId: 'session-a',
    source: { conversationId: 'chat-a', identity },
    reason: 'round-limit',
    cap: 'head',
    headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    pullRequestUrl: 'https://github.com/acme/widgets/pull/42',
    openHref: '/projects/p?chat=session-a&dock=open',
    viewerMayChange: true,
    ...overrides,
  });
  const buttons = () =>
    screen.getAllByRole('button').map((button) => button.textContent);

  beforeEach(() => {
    feedbackSdk.sendAgain.mockClear();
    feedbackSdk.turnOff.mockClear();
  });

  test('paused: Send again is the one primary action, first, then Open pull request, Turn off last', async () => {
    renderCard(feedbackItem());
    const actions = document.querySelector(
      '.attention-item__footer .notice-actions',
    );
    expect(
      [...(actions?.children ?? [])].map((element) => element.textContent),
    ).toEqual(['Send again', 'Open pull request', 'Turn off agent feedback']);
    expect(screen.getByText('Agent feedback')).toBeTruthy();
    expect(screen.getByText('#42 still failing after 3 rounds')).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Send again' });
    expect(send.className).toContain('notice-action--primary');
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => button.className.includes('--primary')),
    ).toEqual([send]);
    expect(
      screen
        .getByRole('link', { name: 'Open pull request' })
        .getAttribute('href'),
    ).toBe('https://github.com/acme/widgets/pull/42');
    await act(async () => fireEvent.click(send));
    expect(feedbackSdk.sendAgain).toHaveBeenCalledWith(
      'http://station.test',
      'chat-a',
      identity,
      { requestScope: feedbackScope },
    );
  });

  test('agent stopped: Open chat is primary and there is no Send again', () => {
    renderCard(
      feedbackItem({
        reason: 'agent-stopped',
        title: '#42 has feedback waiting',
        body: 'Its agent stopped, so 2 failing checks were not sent.',
      }),
    );
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    const open = screen.getByRole('link', { name: 'Open chat' });
    expect(open.getAttribute('href')).toBe(
      '/projects/p?chat=session-a&dock=open',
    );
    expect(open.className).toContain('notice-action--primary');
    expect(buttons()).toContain('Turn off agent feedback');
  });

  test('Turn off turns this pull request off in its own chat', async () => {
    renderCard(feedbackItem());
    await act(async () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Turn off agent feedback' }),
      ),
    );
    expect(feedbackSdk.turnOff).toHaveBeenCalledWith(
      'http://station.test',
      'chat-a',
      identity,
      { requestScope: feedbackScope },
    );
    expect(feedbackSdk.sendAgain).not.toHaveBeenCalled();
  });

  test('a reader who may not change it gets the remedy, not buttons that would be refused', () => {
    renderCard(feedbackItem({ viewerMayChange: false }));
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Turn off agent feedback' }),
    ).toBeNull();
    expect(screen.getByTestId('attention-pr-feedback-remedy').textContent).toBe(
      "Change this from the chat on this Station's owner device.",
    );
    // The way to it stays.
    expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
  });
});

// One fixture per server sentence: the provider service's ("application
// default") and an unbound agent's ("explicit default"), each as the
// station-agent relay records it.
const AMBIGUITY_CASES = [
  ['the provider service', AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE],
  ['an unbound agent', AMBIGUOUS_AGENT_MODEL_CONNECTION_MESSAGE],
] as const;

describe.each(AMBIGUITY_CASES)(
  'AttentionCard: a failed turn refused by %s (slice 0.17)',
  (_source, message) => {
    const RAW = `Station agent did not accept the task turn: ${message}`;

    test('says it in plain words, with the recorded text only under Details', () => {
      renderCard(baseFailure({ body: RAW }));

      expect(screen.getByTestId('attention-cause').textContent).toBe(
        'Couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
      );
      const details = screen.getByTestId('attention-raw');
      // Closed until asked for.
      expect((details as HTMLDetailsElement).open).toBe(false);
      expect(details.tagName).toBe('DETAILS');
      expect(details.textContent).toContain(RAW);
      // The raw sentence appears nowhere outside the Details disclosure.
      const outside = document.body.cloneNode(true) as HTMLElement;
      outside.querySelector('[data-testid="attention-raw"]')?.remove();
      expect(outside.textContent).not.toContain(message);
    });

    test('offers "Open providers", which opens that list and acknowledges the row', async () => {
      renderCard(baseFailure({ body: RAW }), true);

      fireEvent.click(
        await screen.findByRole('link', { name: 'Open providers' }),
      );

      expect(navigate).toHaveBeenCalledWith('/customize/providers');
      expect(acknowledgeAsync).toHaveBeenCalledWith(
        'session-failed:thread-boom',
      );
    });
  },
);

describe('AttentionCard: any other failure cause (slice 0.17)', () => {
  test('is quoted as recorded, with no Details and no extra action', () => {
    renderCard(baseFailure({ body: 'ECONNREFUSED api.example.com:443' }));

    expect(screen.getByTestId('attention-cause').textContent).toBe(
      'ECONNREFUSED api.example.com:443',
    );
    expect(screen.queryByTestId('attention-raw')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open providers' })).toBeNull();
  });
});

describe('AttentionCard — whose waiting phone it is', () => {
  const now = new Date().toISOString();
  const question: DeviceOwnerAttentionItem = {
    id: 'device-owner:phone-1',
    kind: 'device-owner',
    title: 'Is “Old phone” your device?',
    body: 'Until you confirm it, it can open none of your Projects or chats.',
    createdAt: now,
    updatedAt: now,
    source: {
      deviceId: 'phone-1',
      deviceName: 'Old phone',
      addedAt: Date.UTC(2026, 9, 1, 12),
      approvedBy: 'the Station owner',
      scope: 'orchestration:read',
    },
    openHref: '/station/devices',
  };
  const added = new Date(Date.UTC(2026, 9, 1, 12)).toLocaleDateString();
  const press = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));
  const failed =
    'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.';

  test('the row and its question say what Devices with access says, to tell the phones apart', async () => {
    renderCard(question);
    const facts = `Connected with a code, no sign-in. Added ${added} · Approved by the Station owner. Once it’s yours, it can: see chats, files and activity.`;
    expect((await screen.findByTestId('device-to-answer')).textContent).toBe(
      facts,
    );
    press('This is my device');
    expect(
      within(screen.getByRole('alertdialog')).getByTestId('device-facts')
        .textContent,
    ).toBe(facts);
  });

  test('one last used over Tailscale says so, not “no sign-in”', async () => {
    renderCard({
      ...question,
      source: { ...question.source, lastUsedOverTailscale: true },
    });
    expect(
      (await screen.findByTestId('device-to-answer')).textContent,
    ).toContain(
      `Connected with a code, last used over Tailscale. Added ${added}`,
    );
  });

  test.each([
    [
      'full device access, in full',
      [
        ...PAIRING_SCOPE_PRESETS.standard,
        ...DEVICE_REQUESTABLE_EXTRA_SCOPES,
      ].join(' '),
      'Once it’s yours, it can: chat, start and follow work, open a terminal; also run one-off commands and skip approval prompts.',
    ],
    [
      'an uncommon grant by its name',
      'orchestration:read terminal:operate',
      'Its access: custom access.',
    ],
  ])('what a yes gives: %s', async (_, scope, says) => {
    renderCard({ ...question, source: { ...question.source, scope } });
    expect(
      (await screen.findByTestId('device-to-answer')).textContent,
    ).toContain(says);
  });

  test('“This is my device” asks the Devices page’s second question, then answers on its route with a passkey', async () => {
    const previousBase = feedbackScope.apiBase;
    feedbackScope.apiBase = 'http://station.example.test';
    const pending = loginReview();
    pollReview
      .mockResolvedValueOnce(
        Response.json(pending.body, { status: pending.status }),
      )
      .mockResolvedValueOnce(
        Response.json({ status: 'approved', effect: {} }, { status: 200 }),
      );
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      renderCard(question);
      fireEvent.click(
        await screen.findByRole('button', { name: 'This is my device' }),
      );
      const asked = screen.getByRole('alertdialog');
      expect(asked.textContent).toContain(
        'Only if “Old phone” is your own device. It will act as you, the Station owner, with the access it has now.',
      );
      expect(pollReview).not.toHaveBeenCalled();
      press('Yes, this device is mine');
      await screen.findByRole('dialog', { name: 'Confirm it’s you' });
      expect(pollReview).toHaveBeenCalledWith(
        'http://station.example.test/api/pairing/devices/phone-1/owner',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ decision: 'mine' }),
        }),
      );
      press('Confirm with passkey');
      expect(open).toHaveBeenCalledWith(
        pending.body.transaction.reviewUrl,
        '_blank',
        'noopener',
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), {
        timeout: 4000,
      });
      expect(screen.queryByText(failed)).toBeNull();
      expect(invalidate).toHaveBeenCalled();
    } finally {
      feedbackScope.apiBase = previousBase;
      open.mockRestore();
    }
  });

  test('“Not mine” asks what Devices with access asks, naming only what waits; Cancel removes nothing', async () => {
    pollReview.mockResolvedValueOnce(new Response(null, { status: 204 }));
    attentionItems.current = [
      { id: 'automations-held', kind: 'automations-held' },
    ];
    renderCard(question);
    fireEvent.click(await screen.findByRole('button', { name: 'Not mine' }));
    const asked = screen.getByRole('alertdialog');
    expect(asked.textContent).toContain('Is Old phone not yours?');
    expect(asked.textContent).toContain(
      'It loses access right away. Station then holds older automations until you confirm them. You can take this back later, from the list of removed devices.',
    );
    press('Cancel');
    expect(pollReview).not.toHaveBeenCalled();
    press('Not mine');
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Not mine',
      }),
    );
    await waitFor(() =>
      expect(pollReview).toHaveBeenCalledWith(
        `${feedbackScope.apiBase}/api/pairing/devices/phone-1`,
        expect.objectContaining({ method: 'DELETE' }),
      ),
    );
    expect(screen.queryByText(failed)).toBeNull();
  });

  test.each([
    [
      'a confirmation whose status can’t be read says it isn’t known yet',
      new Response(null, { status: 500 }),
      'Station hasn’t confirmed your answer yet. Check the passkey page before you try again.',
    ],
    [
      'a confirmation the owner cancelled says it wasn’t saved',
      Response.json({ status: 'denied' }),
      'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.',
    ],
  ])('%s', async (_, poll, says) => {
    const previousBase = feedbackScope.apiBase;
    feedbackScope.apiBase = 'http://station.example.test';
    const pending = loginReview();
    pollReview
      .mockResolvedValueOnce(
        Response.json(pending.body, { status: pending.status }),
      )
      .mockResolvedValueOnce(poll);
    try {
      renderCard(question);
      fireEvent.click(
        await screen.findByRole('button', { name: 'This is my device' }),
      );
      press('Yes, this device is mine');
      await screen.findByRole('dialog', { name: 'Confirm it’s you' });
      expect(await screen.findByText(says, {}, { timeout: 4000 })).toBeTruthy();
    } finally {
      feedbackScope.apiBase = previousBase;
    }
  });

  test('a refused answer says where to try again', async () => {
    pollReview.mockResolvedValueOnce(
      Response.json({ error: 'approval_requires_operator' }, { status: 403 }),
    );
    renderCard(question);
    fireEvent.click(
      await screen.findByRole('button', { name: 'This is my device' }),
    );
    press('Yes, this device is mine');
    expect(await screen.findByText(failed)).toBeTruthy();
  });
});

describe('AttentionCard — access tokens that wait', () => {
  const now = new Date().toISOString();
  const token = (name: string): WaitingTokenToKeep => ({
    id: `id-${name}`,
    name,
    ownerPrincipalId: 'human:tailscale-serve:sam@example.com',
    scope: 'orchestration:read orchestration:operate',
    madeBy: 'Old phone',
    createdAt: Date.UTC(2026, 9, 1, 12),
    lastUsedAt: null,
    expiresAt: null,
  });
  const waiting = (
    names: string[],
    over: Partial<AccessTokensWaitingAttentionItem> = {},
  ): AccessTokensWaitingAttentionItem => ({
    id: 'access-tokens-waiting',
    kind: 'access-tokens-waiting',
    title: `${names.length} access tokens stopped working`,
    createdAt: now,
    updatedAt: now,
    tokenNames: names,
    nextToKeep: token(names[0]!),
    source: { tokenIds: names.map((name) => `id-${name}`) },
    openHref: '/station/people',
    ...over,
  });
  const keepPath = (name: string) =>
    `${feedbackScope.apiBase}/api/pairing/people/${encodeURIComponent('human:tailscale-serve:sam@example.com')}/tokens/id-${name}/keep`;

  test('asks for one token at a time, with what it is, on its own keep route', async () => {
    pollReview.mockResolvedValueOnce(Response.json({ kept: true }));
    renderCard(waiting(['Backup', 'Deploy']));
    const keep = await screen.findByRole('button', {
      name: 'Keep token Backup',
    });
    expect(screen.getByTestId('token-to-keep').textContent).toBe(
      `Backup · Read & operate · Made ${new Date(Date.UTC(2026, 9, 1, 12)).toLocaleDateString()} · Never used · Never expires`,
    );
    // The device's name is its own element in the sentence.
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'DIV' &&
          element.textContent ===
            'Station has Old phone on record as where it was made, but can’t confirm it.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'It stays off until you keep it. To end it instead, revoke it in People.',
      ),
    ).toBeTruthy();
    // Nothing keeps several.
    expect(screen.queryByRole('button', { name: /Keep all/ })).toBeNull();
    fireEvent.click(keep);
    const asked = screen.getByRole('dialog', { name: 'Keep “Backup”?' });
    expect(asked.textContent).toContain(
      'It works again, with read & operate access, and anything that has it acts as sam@example.com.',
    );
    expect(pollReview).not.toHaveBeenCalled();
    fireEvent.click(within(asked).getByRole('button', { name: 'Keep' }));
    await waitFor(() =>
      expect(pollReview).toHaveBeenCalledWith(
        keepPath('Backup'),
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    expect(pollReview).toHaveBeenCalledTimes(1);
  });

  test('after an answer the next one stands there, and Keep holds for a moment', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      pollReview.mockResolvedValueOnce(Response.json({ kept: true }));
      const view = renderCard(waiting(['Backup', 'Deploy']));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Keep token Backup' }),
      );
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Keep',
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      view.rerender(
        <QueryClientProvider client={new QueryClient()}>
          <AttentionCard item={waiting(['Deploy'])} />
        </QueryClientProvider>,
      );
      const next = await screen.findByRole('button', {
        name: 'Keep token Deploy',
      });
      // A second press of the same place decides nothing.
      expect((next as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(next);
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(KEEP_HOLD_MS);
      });
      expect((next as HTMLButtonElement).disabled).toBe(false);
      expect(pollReview).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('an open question goes when its token goes, and never asks about the next one', async () => {
    const view = renderCard(waiting(['Backup', 'Deploy']));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Keep token Backup' }),
    );
    expect(screen.getByRole('dialog', { name: 'Keep “Backup”?' })).toBeTruthy();
    // Kept or revoked elsewhere: Deploy stands there now.
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <AttentionCard item={waiting(['Deploy'])} />
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: 'Keep token Deploy' });
    expect(screen.queryByRole('dialog')).toBeNull();
    // And it says so.
    expect(
      await screen.findByText(
        '“Backup” was answered elsewhere, so its question closed. Nothing was kept here.',
      ),
    ).toBeTruthy();
    expect(pollReview).not.toHaveBeenCalled();
  });

  test('a newer token first closes the open question too, and says that instead', async () => {
    const view = renderCard(waiting(['Backup', 'Deploy']));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Keep token Backup' }),
    );
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <AttentionCard item={waiting(['Deploy', 'Backup'])} />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText(
        'A newer token now comes first, so the question about “Backup” closed. Nothing was kept.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pollReview).not.toHaveBeenCalled();
  });

  test('where Station doesn’t take the answer from here, only Open People', async () => {
    renderCard(waiting(['a', 'b'], { nextToKeep: undefined }));
    expect(
      await screen.findByRole('link', { name: 'Open People' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Keep/ })).toBeNull();
  });
});
