// @vitest-environment jsdom

import {
  STATION_ENVELOPE_HEADER,
  STATION_ENVELOPE_HEADER_VALUE,
} from '@kontourai/station-contracts/http';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type React from 'react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  ConversationHandoffDialog,
  HANDOFF_CATCH_UP_MESSAGE,
} from '../components/chat-dock/ConversationHandoffDialog';

const handoffConversationToStation = vi.fn();
const readCapability = vi.fn(async () => true);
const gitStatus = vi.fn();
let patches = false;

vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  handoffConversationToStation: (...args: unknown[]) =>
    handoffConversationToStation(...args),
  readConversationStationHandoffCapability: () => readCapability(),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({
    data: [
      { id: 'paired-station-chats', enabled: true },
      { id: 'parallel-worktree', enabled: patches },
    ],
  }),
  useGitStatusQuery: () => ({ data: gitStatus() }),
}));
vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: () => ({
    agentConnections: [],
    selectedProjectConfig: { agents: ['claude'] },
    modelsForAgent: () => [],
    executionModelsForAgent: () => [],
    stillAnsweringFor: () => [],
    defaultEffectiveModelForAgent: () => ({ id: undefined }),
  }),
}));
vi.mock('../hooks/useExecutionStationCatalog', () => ({
  useExecutionStations: () => ({
    settled: true,
    stations: [
      { id: 'current', name: 'Laptop', kind: 'current' },
      { id: 'receiver', name: 'Receiver', kind: 'paired' },
      {
        id: 'asleep',
        name: 'Asleep',
        kind: 'paired',
        readiness: { status: 'unreachable' },
      },
    ],
  }),
}));
vi.mock('../hooks/useStationModelCatalog', () => ({
  useStationModelCatalog: () => ({
    stations: [],
    stationName: 'Receiver',
    loading: false,
    unmatched: false,
    models: [
      {
        id: 'model-r',
        name: 'Receiver model',
        available: true,
        executionAgentId: 'receiver-engine',
        expectedDefinitionFingerprint: 'sha256:profile',
        capabilities: {
          supportsEffort: true,
          supportedEffortLevels: ['low', 'high'],
        },
      },
    ],
  }),
}));
const connection = {
  isCurrent: () => true,
  stationName: 'Receiver',
  capabilities: { startChat: { state: 'allowed' } },
  binding: { version: 1, environmentId: 'receiver', stationName: 'Receiver' },
};
vi.mock('../hooks/useConversationStartTarget', async () => {
  const React = await import('react');
  return {
    useConversationStartTarget: () => {
      const [context, choose] = React.useState<string>();
      return {
        active: true,
        connection,
        connectionError: undefined,
        reconnect: vi.fn(),
        projects: {
          isSuccess: true,
          isError: false,
          data: [{ slug: 'receiver-work', name: 'Receiver work' }],
        },
        context,
        choose,
        options: [
          { value: '__global__', label: 'No project' },
          { value: 'receiver-work', label: 'Receiver work' },
        ],
      };
    },
  };
});

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
});

const claude = {
  slug: 'claude',
  name: 'Claude',
  available: true,
  definitionFingerprint: 'sha256:profile',
  execution: { agentConnectionId: 'claude' },
};

const receipt = {
  version: 1,
  environmentId: 'receiver',
  conversationId: 'conversation:import:one',
  carriedMessages: 4,
  omittedMessages: 0,
  nonTextMessages: 0,
  idempotent: false,
};

function renderDialog(
  onContinuedOnStation = vi.fn(),
  extra: Partial<React.ComponentProps<typeof ConversationHandoffDialog>> = {},
) {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationHandoffDialog
        apiBase="http://station.test"
        conversationId="conversation-a"
        sessionId="session-a"
        currentAgentId="claude"
        projectSlug="project-a"
        agents={[claude] as never}
        projects={
          [
            { slug: 'project-a', name: 'Project A', workingDirectory: '/w' },
          ] as never
        }
        initialMessage=""
        attachments={[]}
        onAccepted={vi.fn()}
        onDispatchStarted={vi.fn()}
        onDefiniteFailure={vi.fn()}
        onClose={vi.fn()}
        onContinuedOnStation={onContinuedOnStation}
        {...extra}
      />
    </QueryClientProvider>,
  );
  return { ...view, onContinuedOnStation };
}

async function chooseReceiver() {
  fireEvent.click(await screen.findByRole('radio', { name: 'Receiver' }));
  fireEvent.change(await screen.findByLabelText('Project on Receiver'), {
    target: { value: 'receiver-work' },
  });
}

describe('continuing a chat on a paired Station', () => {
  beforeEach(() => {
    patches = false;
    vi.clearAllMocks();
    // Queued one-shot answers must not leak into the next test.
    handoffConversationToStation.mockReset();
    sessionStorage.clear();
    readCapability.mockResolvedValue(true);
    gitStatus.mockReturnValue({
      isRepo: true,
      branch: 'main',
      changes: [],
      staged: 1,
      unstaged: 1,
      untracked: 0,
      ahead: 2,
      behind: 0,
      lastCommit: null,
    });
  });

  test('passes picker effort to the first send after reloading an uncertain handoff', async () => {
    handoffConversationToStation
      .mockRejectedValueOnce(new Error('Unconfirmed'))
      .mockResolvedValueOnce(receipt);
    const first = renderDialog();
    await chooseReceiver();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Agent & model: Claude, Receiver model',
      }),
    );
    const picker = within(
      screen.getByRole('dialog', { name: 'Agent & model' }),
    );
    fireEvent.click(picker.getByRole('radio', { name: 'High' }));
    fireEvent.keyDown(picker.getByRole('searchbox'), { key: 'Escape' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue on Receiver' }),
    );
    await screen.findByRole('button', { name: 'Retry safely' });
    first.unmount();
    const second = renderDialog();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Retry safely' }),
    );
    await waitFor(() =>
      expect(second.onContinuedOnStation).toHaveBeenCalledWith(
        expect.objectContaining({
          modelId: 'model-r',
          providerOptions: { effort: 'high' },
        }),
      ),
    );
    expect(handoffConversationToStation.mock.calls[1]?.[2]).toEqual(
      handoffConversationToStation.mock.calls[0]?.[2],
    );
  });

  test('says what stays behind, retries an unconfirmed handoff with the same key, then hands the dock the new chat', async () => {
    const unconfirmed = Object.assign(new Error('Unconfirmed'), {
      status: 502,
      outcome: 'indeterminate',
    });
    handoffConversationToStation
      .mockRejectedValueOnce(unconfirmed)
      .mockResolvedValueOnce(receipt);
    const { onContinuedOnStation } = renderDialog();
    await chooseReceiver();
    expect(
      screen.getByText(
        '2 uncommitted changes and 2 unpushed commits on main stay on this machine. Commit and push first to use them there.',
      ),
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue on Receiver' }),
    );
    expect(
      await screen.findByText(
        "Receiver didn't confirm the handoff. Retrying won't create a second chat.",
      ),
    ).toBeTruthy();
    expect(onContinuedOnStation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry safely' }));
    await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalledTimes(1));

    const [first, second] = handoffConversationToStation.mock.calls;
    expect(first![0]).toBe('http://station.test');
    expect(first![1]).toBe('receiver');
    expect(first![2]).toEqual({
      idempotencyKey: expect.any(String),
      conversationId: 'conversation-a',
      targetAgent: 'claude',
      projectSlug: 'receiver-work',
    });
    expect(second![2]).toEqual(first![2]);
    expect(onContinuedOnStation).toHaveBeenCalledWith(
      expect.objectContaining({
        connection,
        receipt,
        agentSlug: 'claude',
        projectSlug: 'receiver-work',
        projectName: 'Receiver work',
        executionAgentId: 'receiver-engine',
        expectedDefinitionFingerprint: 'sha256:profile',
        modelId: 'model-r',
        message: HANDOFF_CATCH_UP_MESSAGE,
      }),
    );
    // Settled: nothing is left to replay.
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  test('sends only the approved digest, retaining the same request after a reload without storing patch text', async () => {
    patches = true;
    const digest = 'c'.repeat(64);
    const patch = 'diff --git a/one.ts b/one.ts\n+reviewed-change';
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ success: true, data: { digest, patch } }),
    );
    vi.stubGlobal('fetch', fetch);
    handoffConversationToStation
      .mockRejectedValueOnce(
        Object.assign(new Error('lost'), { outcome: 'indeterminate' }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('Enable Parallel worktree changes.'), {
          status: 404,
          code: 'feature_preview_disabled',
        }),
      )
      .mockResolvedValueOnce({ ...receipt, checkpointDigest: digest });
    try {
      const first = renderDialog();
      await chooseReceiver();
      expect(fetch).not.toHaveBeenCalled();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Review last turn’s patch' }),
      );
      const check = await screen.findByRole('checkbox', {
        name: 'Include patch as context on Receiver',
      });
      expect((check as HTMLInputElement).checked).toBe(false);
      expect(
        (screen.getByLabelText('Last turn patch') as HTMLTextAreaElement).value,
      ).toBe(patch);
      expect(handoffConversationToStation).not.toHaveBeenCalled();
      fireEvent.click(check);
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue on Receiver' }),
      );
      await screen.findByRole('button', { name: 'Retry safely' });
      const sent = handoffConversationToStation.mock.calls[0]![2];
      expect(sent.checkpointDigest).toBe(digest);
      const preview = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
      expect(preview.reviewKey).toBe(sent.idempotencyKey);
      expect(preview.idempotencyKey).toBeUndefined();
      expect(JSON.stringify(sessionStorage)).not.toContain('reviewed-change');
      first.unmount();
      const second = renderDialog();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Retry safely' }),
      );
      await screen.findByText(
        'To retry, enable Parallel worktree changes in Settings.',
      );
      expect(handoffConversationToStation.mock.calls[1]![2]).toEqual(sent);
      fireEvent.click(screen.getByRole('button', { name: 'Retry safely' }));
      await waitFor(() =>
        expect(second.onContinuedOnStation).toHaveBeenCalledOnce(),
      );
      expect(handoffConversationToStation.mock.calls[2]![2]).toEqual(sent);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a busy source during recovery keeps the unconfirmed import key', async () => {
    handoffConversationToStation
      .mockRejectedValueOnce(
        Object.assign(new Error('Lost reply'), {
          status: 502,
          outcome: 'indeterminate',
        }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('Busy'), {
          status: 409,
          code: 'conversation_handoff_predecessor_busy',
        }),
      )
      .mockResolvedValueOnce(receipt);
    const { onContinuedOnStation } = renderDialog();
    await chooseReceiver();
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue on Receiver' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Retry safely' }),
    );
    expect(
      await screen.findByText('Wait for this chat to finish, then retry.'),
    ).toBeTruthy();
    expect(onContinuedOnStation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry safely' }));
    await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalledTimes(1));
    expect(handoffConversationToStation.mock.calls[2]![2]).toEqual(
      handoffConversationToStation.mock.calls[0]![2],
    );
  });

  test("the source Station's definite refusal, read by the real client, is shown and the next attempt is a new request", async () => {
    const real = await vi.importActual<
      typeof import('@kontourai/station-sdk/client')
    >('@kontourai/station-sdk/client');
    const fetch = vi.fn(async () =>
      Response.json(
        {
          success: false,
          code: 'peer_conversation_handoff_refused',
          error: 'The paired Station refused this chat.',
        },
        {
          status: 424,
          headers: { [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE },
        },
      ),
    );
    vi.stubGlobal('fetch', fetch);
    handoffConversationToStation
      .mockImplementationOnce((...args: unknown[]) =>
        real.handoffConversationToStation(
          ...(args as Parameters<typeof real.handoffConversationToStation>),
        ),
      )
      .mockResolvedValueOnce(receipt);
    try {
      const { onContinuedOnStation } = renderDialog();
      await chooseReceiver();
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue on Receiver' }),
      );
      expect((await screen.findByRole('alert')).textContent).toBe(
        "Receiver didn't take this chat. Check that it has this Agent and the chosen project.",
      );
      expect(
        screen.getByRole('button', { name: 'Continue on Receiver' }),
      ).toBeTruthy();
      expect(Object.keys(sessionStorage)).toEqual([]);
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue on Receiver' }),
      );
      await waitFor(() =>
        expect(onContinuedOnStation).toHaveBeenCalledTimes(1),
      );
      const [first, second] = handoffConversationToStation.mock.calls;
      expect(second![2].idempotencyKey).not.toBe(first![2].idempotencyKey);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a reload during an unconfirmed handoff offers that same request again', async () => {
    handoffConversationToStation.mockRejectedValueOnce(
      Object.assign(new Error('lost'), { outcome: 'indeterminate' }),
    );
    const firstView = renderDialog();
    await chooseReceiver();
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue on Receiver' }),
    );
    await screen.findByRole('button', { name: 'Retry safely' });
    const key = handoffConversationToStation.mock.calls[0]![2].idempotencyKey;
    firstView.unmount();

    handoffConversationToStation.mockResolvedValueOnce(receipt);
    const { onContinuedOnStation } = renderDialog();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Retry safely' }),
    );
    await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalledTimes(1));
    expect(handoffConversationToStation.mock.calls[1]![2]).toEqual({
      idempotencyKey: key,
      conversationId: 'conversation-a',
      targetAgent: 'claude',
      projectSlug: 'receiver-work',
    });
  });

  test('offers no other Station when this one cannot hand a chat off', async () => {
    readCapability.mockResolvedValue(false);
    renderDialog();
    await waitFor(() => expect(readCapability).toHaveBeenCalled());
    expect(screen.queryByRole('radiogroup', { name: 'Station' })).toBeNull();
  });

  test.each([
    [
      'peer_conversation_handoff_access_refused',
      "Receiver didn't let this Station continue chats there. Check the pairing's access in the Station menu.",
    ],
    [
      'peer_conversation_handoff_pairing_required',
      'Receiver is connected with a device sign-in. Pair it as a Station from the Station menu to continue chats there.',
    ],
    [
      'conversation_import_deleted',
      'That chat was removed on Receiver. Try again to send a fresh copy.',
    ],
  ])('the refusal %s says why', async (code, message) => {
    const real = await vi.importActual<
      typeof import('@kontourai/station-sdk/client')
    >('@kontourai/station-sdk/client');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { success: false, code, error: 'refused' },
          {
            status: 424,
            headers: {
              [STATION_ENVELOPE_HEADER]: STATION_ENVELOPE_HEADER_VALUE,
            },
          },
        ),
      ),
    );
    handoffConversationToStation.mockImplementationOnce((...args: unknown[]) =>
      real.handoffConversationToStation(
        ...(args as Parameters<typeof real.handoffConversationToStation>),
      ),
    );
    try {
      renderDialog();
      await chooseReceiver();
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue on Receiver' }),
      );
      expect((await screen.findByRole('alert')).textContent).toBe(message);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a typed draft leaves through the composer's send preparation and is cleared with its quotes", async () => {
    handoffConversationToStation.mockResolvedValueOnce(receipt);
    const quote = { id: 'q1', text: 'quoted' } as never;
    const prepareDraft = vi.fn(async () => ({
      text: 'Prepared: carry on @mention-expanded',
      draft: 'carry on',
      quotes: [quote],
    }));
    const { onContinuedOnStation } = renderDialog(vi.fn(), {
      initialMessage: 'carry on',
      prepareDraft,
    });
    await chooseReceiver();
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue on Receiver' }),
    );
    await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalledTimes(1));
    expect(prepareDraft).toHaveBeenCalledTimes(1);
    expect(onContinuedOnStation).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Prepared: carry on @mention-expanded',
        clearsComposer: true,
        sentQuotes: [quote],
      }),
    );
  });

  const draftQuote = {
    version: 1 as const,
    origin: 'http://station.test',
    sessionId: 'session-a',
    turnId: 't',
    messageId: 'm',
    revision: 'c'.repeat(64),
    excerpt: 'quoted answer',
  };
  const prepared = {
    text: '> quoted answer\n\ncarry on',
    draft: 'carry on',
    quotes: [draftQuote],
  };

  test('a double click prepares and hands off once', async () => {
    let release!: (value: typeof prepared) => void;
    const prepareDraft = vi.fn(
      () =>
        new Promise<typeof prepared>((resolve) => {
          release = resolve;
        }),
    );
    handoffConversationToStation.mockResolvedValue(receipt);
    const { onContinuedOnStation } = renderDialog(vi.fn(), {
      initialMessage: 'carry on',
      draftQuotes: [draftQuote],
      prepareDraft,
    });
    await chooseReceiver();
    const button = screen.getByRole('button', { name: 'Continue on Receiver' });
    fireEvent.click(button);
    fireEvent.click(button);
    release(prepared);
    await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prepareDraft).toHaveBeenCalledTimes(1);
    expect(handoffConversationToStation).toHaveBeenCalledTimes(1);
    expect(onContinuedOnStation).toHaveBeenCalledTimes(1);
  });

  test('a draft preparation that throws ends in a closable error, and nothing is sent', async () => {
    const prepareDraft = vi.fn(async () => {
      throw new Error('mention lookup failed');
    });
    renderDialog(vi.fn(), { initialMessage: 'carry on', prepareDraft });
    await chooseReceiver();
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue on Receiver' }),
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Your draft couldn't be prepared, so nothing was sent. Try again.",
    );
    expect(handoffConversationToStation).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole('button', {
          name: 'Continue on Receiver',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (
        screen.getByRole('button', {
          name: 'Cancel agent handoff',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  test('a retry after an unconfirmed answer still clears the draft it sent', async () => {
    handoffConversationToStation
      .mockRejectedValueOnce(
        Object.assign(new Error('lost'), { outcome: 'indeterminate' }),
      )
      .mockResolvedValueOnce(receipt);
    const prepareDraft = vi.fn(async () => prepared);
    const { onContinuedOnStation } = renderDialog(vi.fn(), {
      initialMessage: 'carry on',
      draftQuotes: [draftQuote],
      prepareDraft,
    });
    await chooseReceiver();
    fireEvent.click(
      screen.getByRole('button', { name: 'Continue on Receiver' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Retry safely' }),
    );
    await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalledOnce());
    expect(prepareDraft).toHaveBeenCalledOnce();
    expect(onContinuedOnStation).toHaveBeenCalledWith(
      expect.objectContaining({
        message: prepared.text,
        clearsComposer: true,
        sentQuotes: [draftQuote],
      }),
    );
  });

  test.each([
    ['the same draft is still in the composer', 'carry on', true],
    ['a newer draft replaced it', 'something new', false],
  ])(
    'a reload-and-retry clears the composer only when %s',
    async (_name, composer, clears) => {
      handoffConversationToStation.mockRejectedValueOnce(
        Object.assign(new Error('lost'), { outcome: 'indeterminate' }),
      );
      const first = renderDialog(vi.fn(), {
        initialMessage: 'carry on',
        draftQuotes: [draftQuote],
        prepareDraft: vi.fn(async () => prepared),
      });
      await chooseReceiver();
      fireEvent.click(
        screen.getByRole('button', { name: 'Continue on Receiver' }),
      );
      await screen.findByRole('button', { name: 'Retry safely' });
      first.unmount();

      handoffConversationToStation.mockResolvedValueOnce(receipt);
      const { onContinuedOnStation } = renderDialog(vi.fn(), {
        initialMessage: composer,
        draftQuotes: clears ? [draftQuote] : [],
        prepareDraft: vi.fn(async () => prepared),
      });
      fireEvent.click(
        await screen.findByRole('button', { name: 'Retry safely' }),
      );
      await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalledOnce());
      expect(onContinuedOnStation).toHaveBeenCalledWith(
        expect.objectContaining({
          message: prepared.text,
          clearsComposer: clears,
          // What the earlier request sent, whether or not the composer clears.
          sentQuotes: [draftQuote],
        }),
      );
    },
  );

  test('the dialog says what it does once another Station is chosen', async () => {
    renderDialog();
    expect(screen.getByRole('dialog', { name: 'Switch agent' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Switch agent' })).toBeTruthy();
    await chooseReceiver();
    expect(
      screen.getByRole('dialog', { name: 'Continue elsewhere' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Continue elsewhere' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'This Station' }));
    expect(screen.getByRole('dialog', { name: 'Switch agent' })).toBeTruthy();
  });

  test('two starts before any render still hand off once (the starting guard)', async () => {
    handoffConversationToStation.mockResolvedValue(receipt);
    const prepareDraft = vi.fn(async () => prepared);
    const { onContinuedOnStation } = renderDialog(vi.fn(), {
      initialMessage: 'carry on',
      draftQuotes: [draftQuote],
      prepareDraft,
    });
    await chooseReceiver();
    const button = screen.getByRole('button', {
      name: 'Continue on Receiver',
    }) as HTMLButtonElement;
    // Both clicks land before React renders the pending state.
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(onContinuedOnStation).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prepareDraft).toHaveBeenCalledTimes(1);
    expect(handoffConversationToStation).toHaveBeenCalledTimes(1);
    expect(onContinuedOnStation).toHaveBeenCalledTimes(1);
  });

  test('a paired Station that is not ready is shown greyed with why, and cannot be chosen', async () => {
    renderDialog();
    const asleep = (await screen.findByRole('radio', {
      name: /Asleep/,
    })) as HTMLInputElement;
    expect(asleep.disabled).toBe(true);
    expect(screen.getByText('Unreachable')).toBeTruthy();
    fireEvent.click(asleep);
    expect(screen.getByRole('dialog', { name: 'Switch agent' })).toBeTruthy();
    expect(
      (screen.getByRole('radio', { name: 'Receiver' }) as HTMLInputElement)
        .disabled,
    ).toBe(false);
  });
});
