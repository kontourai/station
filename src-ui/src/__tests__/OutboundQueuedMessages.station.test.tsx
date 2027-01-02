// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { OutboundQueuedMessages } from '../components/chat/OutboundQueuedMessages';
import { UnsentMessages } from '../components/chat/UnsentMessages';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';
import { outboundStationIdentity } from '../connections/station-state';
import { activeChatsStore } from '../contexts/active-chats-store';
import { projectOutboundQueueEntries } from '../hooks/outboundQueueProjection';
import {
  _resetOutboundQueueStorage,
  _setOutboundQueueStorage,
  noteCurrentStation,
  type OutboundDispatchTransport,
  OutboundKeyRetiredError,
  outboundDispatch,
} from '../lib/outboundQueue';

/** Opens one message's own menu and picks a row of it. */
const choose = (action: string, row = 0) => {
  fireEvent.click(
    screen.getAllByRole('button', { name: 'More message actions' })[row]!,
  );
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
};

const host = outboundStationIdentity(conversationConnection('host'));
const peer = conversationConnection('relay');
const owner = outboundStationIdentity(peer);
const sessionId = 'peer-tab';
const conversationId = 'peer-conversation';
const errors = vi.fn();
const read = async () =>
  (await outboundDispatch.snapshot()).filter(
    (row) =>
      row.station?.environmentId === owner.environmentId &&
      row.conversationId === conversationId,
  );

beforeEach(async () => {
  const values = new Map<string, unknown>();
  _setOutboundQueueStorage({
    getItem: async (key) => values.get(key),
    setItem: async (key, value) => {
      values.set(key, value);
    },
    updateItem: async (key, update) => {
      values.set(key, update(values.get(key)));
    },
  });
  noteCurrentStation(host);
  errors.mockReset();
  activeChatsStore.initChat(sessionId, {
    agentSlug: 'codex',
    agentName: 'Codex',
    title: 'Peer chat',
    conversationId,
    stationBinding: peer.binding,
  });
  for (const [station, conversation, id] of [
    [host, 'host-conversation', 'one'],
    [owner, conversationId, 'one'],
    [owner, conversationId, 'two'],
    [owner, 'other-peer-conversation', 'one'],
  ] as const) {
    await outboundDispatch.enqueue({
      clientTurnId: id,
      sessionId,
      conversationId: conversation,
      station,
      agentSlug: 'codex',
      content: `${conversation}-${id}`,
    });
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  activeChatsStore.removeChat(sessionId);
  noteCurrentStation(undefined);
  _resetOutboundQueueStorage();
});

function bound(children: React.ReactNode) {
  return (
    <ConversationConnectionProvider
      value={{
        apiBase: peer.targetApiBase,
        station: peer,
        requestScope: { ...peer.requestScope, isCurrent: peer.isCurrent },
      }}
    >
      {children}
    </ConversationConnectionProvider>
  );
}
async function mountRows() {
  const viewFor = (turns: Awaited<ReturnType<typeof read>>) =>
    bound(
      <OutboundQueuedMessages
        sessionId={sessionId}
        turns={turns}
        onError={errors}
        onRetry={vi.fn()}
      />,
    );
  const view = render(viewFor(await read()));
  return { ...view, refresh: async () => view.rerender(viewFor(await read())) };
}
async function expectDecoys() {
  const rows = await outboundDispatch.snapshot();
  expect(
    rows
      .filter((row) => row.conversationId !== conversationId)
      .map((row) => row.content),
  ).toEqual(['host-conversation-one', 'other-peer-conversation-one']);
  expect(errors).not.toHaveBeenCalled();
}

const original = {
  station: owner,
  sessionId,
  conversationId,
  clientTurnId: 'one',
  agentSlug: 'codex',
  content: '  Read this file.\n',
  attachments: [
    { id: 'file', name: 'note.txt', type: 'text/plain', size: 1, data: 'YQ==' },
  ],
  requestedModel: 'chosen-model',
  expectedEngine: { kind: 'station' as const },
  expectedCredential: { profileRef: 'chosen-account' },
};
const reason =
  "Your agents changed just now, so this wasn't sent. Send it again.";

async function mountRefusal() {
  await outboundDispatch.enqueue(original);
  await outboundDispatch.flush(
    async () => ({
      kind: 'refused',
      reason,
      code: 'agent_configuration_changed',
    }),
    { station: owner },
  );
  const project = async () => {
    projectOutboundQueueEntries(await read(), undefined, peer);
    return bound(
      <OutboundQueuedMessages
        sessionId={sessionId}
        turns={activeChatsStore.getSnapshot()[sessionId]!.outboundQueuedTurns!}
        onError={errors}
        onRetry={(key) => outboundDispatch.retry(key, owner, conversationId)}
      />,
    );
  };
  const view = render(await project());
  expect(screen.getByText(reason)).toBeTruthy();
  return async () => {
    await act(async () => view.rerender(await project()));
    expect(screen.queryByText(reason)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  };
}

test('Send again replaces the refused key in place and sends its saved message exactly once', async () => {
  const refresh = await mountRefusal();
  const send = vi.fn<OutboundDispatchTransport>().mockResolvedValue({
    kind: 'accepted',
    providerTurnId: 'accepted-turn',
  });
  const flush = () => outboundDispatch.flush(send, { station: owner });
  await flush();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
  await waitFor(async () => expect((await read())[0]?.status).toBe('pending'));
  await refresh();
  const [fresh, following] = await read();
  expect(following?.clientTurnId).toBe('two');
  expect(fresh?.clientTurnId).toBeTruthy();
  expect(fresh?.clientTurnId).not.toBe('one');
  expect(fresh?.attempts).toBe(0);
  expect(fresh?.lastAttemptAt).toBeUndefined();
  expect(fresh?.lastError).toBeUndefined();
  expect(fresh?.refusalCode).toBeUndefined();
  await expect(
    outboundDispatch.sendAgain('one', owner, conversationId),
  ).rejects.toThrow('Queued turn no longer exists');
  await expect(outboundDispatch.enqueue(original)).rejects.toBeInstanceOf(
    OutboundKeyRetiredError,
  );
  await flush();
  await flush();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toMatchObject({
    ...original,
    clientTurnId: fresh!.clientTurnId,
  });
  await expectDecoys();
});

test('Edit clears a refusal but waits for Send now before sending the edited text', async () => {
  const refresh = await mountRefusal();
  choose('Edit');
  expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  const input = screen.getByRole('textbox', { name: 'Edit queued message' });
  fireEvent.change(input, { target: { value: 'Read the first line.' } });
  fireEvent.blur(input);
  await waitFor(async () =>
    expect((await read())[0]?.content).toBe('Read the first line.'),
  );
  await refresh();
  const [edited] = await read();
  expect(edited?.status).toBe('failed');
  expect(edited?.clientTurnId).not.toBe('one');
  const send = vi.fn<OutboundDispatchTransport>().mockResolvedValue({
    kind: 'accepted',
    providerTurnId: 'edited-turn',
  });
  await outboundDispatch.flush(send, { station: owner });
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
  await waitFor(async () => expect((await read())[0]?.status).toBe('pending'));
  await outboundDispatch.flush(send, { station: owner });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toMatchObject({
    ...original,
    clientTurnId: edited!.clientTurnId,
    content: 'Read the first line.',
  });
  await expectDecoys();
});

test('a refused key cannot be retried or restored by a stale window after replacement', async () => {
  await mountRefusal();
  await expect(
    outboundDispatch.retry('one', owner, conversationId),
  ).rejects.toThrow('Send it again as a new message');
  await outboundDispatch.edit('one', 'Replacement', owner, conversationId);
  await expect(outboundDispatch.enqueue(original)).rejects.toBeInstanceOf(
    OutboundKeyRetiredError,
  );
  await expect(outboundDispatch.beginLive(original)).rejects.toBeInstanceOf(
    OutboundKeyRetiredError,
  );
  await expectDecoys();
});

test('a retired peer lease cannot replace a refusal', async () => {
  await mountRefusal();
  vi.spyOn(peer, 'isCurrent').mockReturnValue(false);
  fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
  await waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
  expect((await read())[0]).toMatchObject({
    clientTurnId: 'one',
    status: 'failed',
    lastError: reason,
  });
});

test('neither Send again nor Edit can bypass provider recovery', async () => {
  await outboundDispatch.flush(
    async () => ({
      kind: 'refused',
      code: 'model_provider_ambiguous',
      reason: 'Choose a provider.',
    }),
    { station: owner },
  );
  await expect(
    outboundDispatch.sendAgain('one', owner, conversationId),
  ).rejects.toThrow('Provider configuration');
  await expect(
    outboundDispatch.edit('one', 'Change', owner, conversationId),
  ).rejects.toThrow('Provider configuration');
  expect((await read())[0]).toMatchObject({
    clientTurnId: 'one',
    status: 'failed',
    refusalCode: 'model_provider_ambiguous',
  });
  await expectDecoys();
});

test('peer Edit changes its persisted row without touching colliding host or conversation keys', async () => {
  await mountRows();
  choose('Edit');
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Edit queued message' }),
    { target: { value: 'edited peer text' } },
  );
  fireEvent.keyDown(
    screen.getByRole('textbox', { name: 'Edit queued message' }),
    { key: 'Enter' },
  );
  await waitFor(async () =>
    expect((await read())[0]?.content).toBe('edited peer text'),
  );
  await expectDecoys();
});

test('peer reorder, merge and undo persist within the owning conversation', async () => {
  const view = await mountRows();
  choose('Move up', 1);
  await waitFor(async () =>
    expect((await read()).map((row) => row.clientTurnId)).toEqual([
      'two',
      'one',
    ]),
  );
  await view.refresh();
  choose('Merge with the next one…');
  fireEvent.click(screen.getByRole('button', { name: 'Merge messages' }));
  await waitFor(async () => expect(await read()).toHaveLength(1));
  expect((await read())[0]?.content).toBe(
    'peer-conversation-two\n\npeer-conversation-one',
  );
  await view.refresh();
  choose('Undo merge');
  await waitFor(async () =>
    expect((await read()).map((row) => row.clientTurnId)).toEqual([
      'two',
      'one',
    ]),
  );
  await expectDecoys();
});

test('peer Discard retires its exact saved row', async () => {
  render(
    bound(
      <OutboundQueuedMessages
        sessionId={sessionId}
        turns={await read()}
        onError={errors}
        onRetry={vi.fn()}
      />,
    ),
  );
  choose('Discard');
  await waitFor(async () =>
    expect((await read()).map((row) => row.clientTurnId)).toEqual(['two']),
  );
  expect((await outboundDispatch.retiredKeys(owner)).discarded).toContain(
    'one',
  );
  await expectDecoys();
});

test('peer unsent Discard removes the matching durable copy as well as the local record', async () => {
  const messages = [
    { id: 'one', content: 'refused peer text', reason: 'Refused', at: 1 },
  ];
  activeChatsStore.updateChat(sessionId, { unsentMessages: messages });
  render(bound(<UnsentMessages sessionId={sessionId} messages={messages} />));
  fireEvent.click(
    within(screen.getByRole('region', { name: 'Unsent messages' })).getByRole(
      'button',
      { name: 'Discard unsent message' },
    ),
  );
  await waitFor(async () =>
    expect((await read()).map((row) => row.clientTurnId)).toEqual(['two']),
  );
  expect(activeChatsStore.getSnapshot()[sessionId]?.unsentMessages).toEqual([]);
  await expectDecoys();
});

test('a retired peer lease cannot discard a saved turn or its unsent record', async () => {
  const messages = [
    { id: 'one', content: 'refused peer text', reason: 'Refused', at: 1 },
  ];
  activeChatsStore.updateChat(sessionId, { unsentMessages: messages });
  vi.spyOn(peer, 'isCurrent').mockReturnValue(false);
  render(
    bound(
      <>
        <OutboundQueuedMessages
          sessionId={sessionId}
          turns={await read()}
          onError={errors}
          onRetry={vi.fn()}
        />
        <UnsentMessages sessionId={sessionId} messages={messages} />
      </>,
    ),
  );
  choose('Discard');
  fireEvent.click(
    screen.getByRole('button', { name: 'Discard unsent message' }),
  );
  await waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
  expect(await read()).toHaveLength(2);
  expect(activeChatsStore.getSnapshot()[sessionId]?.unsentMessages).toEqual(
    messages,
  );
});
