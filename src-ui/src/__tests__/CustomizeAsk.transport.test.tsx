/**
 * @vitest-environment jsdom
 *
 * "Ask Station to set something up" must send nothing by itself. The button
 * opens a new chat with the request as a draft, and only the person's Send
 * starts a turn. The dock is stood in for by a listener that behaves as the
 * real one does at its boundary: it takes the intent, puts `initialPrompt` in
 * its composer, starts at once only for `startWithDefault`, and sends through
 * `fetch` (`/api/orchestration/chat`) when told to. So a regression that
 * dispatches a start intent, or posts a turn itself, shows up as a chat
 * request before Send.
 */

import {
  agentId,
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  newChatIntentCarriesPayload,
  OPEN_NEW_CHAT_EVENT,
  readNewChatIntent,
} from '../lib/newChatIntent';

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  engines: [] as unknown[],
  /** The Agent Station has recorded for new chats, as the page names it. */
  newChatDefault: undefined as { slug: string } | undefined,
}));
const navigate = vi.hoisted(() => vi.fn());
const setDockState = vi.hoisted(() => vi.fn());
const fetchMock = vi.hoisted(() => vi.fn());

vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({ data: state.engines }),
  telemetry: { track: vi.fn() },
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => state.agents,
}));
vi.mock('../components/NewChatDefaultChooser', () => ({
  useNewChatDefaultChoices: () => ({ current: state.newChatDefault }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
  useNavigationActions: () => ({ setDockState }),
}));

import { AskStationButton } from '../views/customize/AskStationButton';

/** An engine's own Agent, as the enriched catalog serves a detected engine. */
function engineAgent(id: string, name: string) {
  return {
    slug: agentId(id),
    name,
    available: true,
    engineId: engineId(id),
    engineDisplayName: name,
    engineConnectionType: id,
    provenance: {
      origin: 'engine-detection',
      engineId: id,
      detectedAt: '2026-11-20T10:00:00.000Z',
    },
    execution: { agentConnectionId: engineConnectionId(id) },
  };
}

function readyEngine(id: string, name: string) {
  return {
    id,
    name,
    type: id,
    kind: 'agent',
    config: {},
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    setup: { state: 'ready', detected: true, configured: true },
    prerequisites: [],
  };
}

function send(text: string, slug: string | undefined) {
  void fetch('/api/orchestration/chat', {
    method: 'POST',
    body: JSON.stringify({ agent: slug, message: text }),
  });
}

/**
 * A dock pane at its boundary: a composer fed by the new-chat intent,
 * answering a request as `ChatDock.requestNewChat` does. A plain "show me New
 * chat" with a draft open reveals and focuses that draft and keeps it. A
 * request that carries something replaces the draft, except one that asks to
 * fill only an empty draft (`fillOnlyIfEmpty`): this pane decides from its OWN
 * draft, text and attachments both, filling an empty one and keeping any other.
 * It sends through `fetch` only when told to. The real dock's own decision is
 * exercised against the real pane in `ChatWorkspacePaneComposerDraft.test.tsx`;
 * this stand-in is for what leaves the browser.
 */
function StandInDock({
  listening = true,
  name = 'Message',
}: {
  listening?: boolean;
  name?: string;
}) {
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState(0);
  const [agent, setAgent] = useState<string | undefined>();
  const [open, setOpen] = useState(false);
  const own = useRef({ open: false, text: '', files: 0 });
  own.current = { open, text: draft, files };
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!listening) return;
    const onIntent = (event: Event) => {
      const intent = readNewChatIntent(event);
      event.preventDefault();
      const mine = own.current;
      const hasContent = mine.text.trim().length > 0 || mine.files > 0;
      const keeps =
        mine.open &&
        (!newChatIntentCarriesPayload(intent) ||
          (intent.fillOnlyIfEmpty && hasContent));
      if (keeps) {
        box.current?.focus();
        return;
      }
      setOpen(true);
      const slug = intent.selection?.agentSlug;
      setDraft(intent.initialPrompt ?? '');
      setFiles(0);
      setAgent(slug);
      if (intent.startWithDefault) send(intent.initialPrompt ?? '', slug);
    };
    window.addEventListener(OPEN_NEW_CHAT_EVENT, onIntent);
    return () => window.removeEventListener(OPEN_NEW_CHAT_EVENT, onIntent);
  }, [listening]);
  return (
    <div>
      <textarea
        ref={box}
        aria-label={name}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <output aria-label={name === 'Message' ? 'Agent' : `${name} agent`}>
        {agent ?? ''}
      </output>
      <button
        type="button"
        aria-label={`Attach to ${name}`}
        onClick={() => {
          setOpen(true);
          setFiles((count) => count + 1);
        }}
      >
        Attach
      </button>
      <output aria-label={`${name} attachments`}>{files}</output>
      <button type="button" onClick={() => send(draft, agent)}>
        Send
      </button>
    </div>
  );
}

const chatRequests = () =>
  fetchMock.mock.calls.filter(([url]) =>
    String(url).startsWith('/api/orchestration/chat'),
  );

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
  navigate.mockReset();
  setDockState.mockReset();
  state.agents = [engineAgent('claude', 'Claude Code')];
  state.engines = [readyEngine('claude', 'Claude Code')];
  state.newChatDefault = undefined;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Ask Station to set something up', () => {
  test('opens the request as a draft for the chosen Agent and sends nothing until Send', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );

    // The draft is in the composer, on the Agent the header's Ask uses.
    const draft = (screen.getByLabelText('Message') as HTMLTextAreaElement)
      .value;
    expect(draft).toContain('system_status');
    expect(draft).toContain('navigate_to');
    expect(screen.getByLabelText('Agent').textContent).toBe('claude');
    // Nothing was sent.
    expect(chatRequests()).toHaveLength(0);

    // Send is the person's: one request, carrying the draft.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(chatRequests()).toHaveLength(1);
    expect(JSON.parse(String(chatRequests()[0][1]?.body)).message).toBe(draft);
  });

  test('opens on the Agent new chats start on when the Assistant cannot start, not the first one listed', () => {
    // Codex is listed first and can start; Claude Code is the recorded default.
    state.agents = [
      engineAgent('codex', 'Codex'),
      engineAgent('claude', 'Claude Code'),
    ];
    state.engines = [
      readyEngine('codex', 'Codex'),
      readyEngine('claude', 'Claude Code'),
    ];
    state.newChatDefault = { slug: 'claude' };
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
    expect(screen.getByLabelText('Agent').textContent).toBe('claude');
  });

  test('opens on the first Agent that can start when the default cannot', () => {
    state.agents = [
      engineAgent('codex', 'Codex'),
      engineAgent('claude', 'Claude Code'),
    ];
    // Claude Code is the default but has no connection able to start a chat.
    state.engines = [readyEngine('codex', 'Codex')];
    state.newChatDefault = { slug: 'claude' };
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
    expect(screen.getByLabelText('Agent').textContent).toBe('codex');
  });

  test('the draft stays editable before it is sent', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: 'Add a local model' },
    });
    expect(chatRequests()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(JSON.parse(String(chatRequests()[0][1]?.body)).message).toBe(
      'Add a local model',
    );
  });

  test('with no Agent able to start a chat it opens Engines and sends nothing', () => {
    state.agents = [];
    state.engines = [];
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
    expect(navigate).toHaveBeenCalledWith('/customize/engines');
    expect(chatRequests()).toHaveLength(0);
    expect(
      (screen.getByLabelText('Message') as HTMLTextAreaElement).value,
    ).toBe('');
  });

  test('with no dock listening it opens the dock and hands over the draft once it listens, still sending nothing', async () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    const view = render(
      <>
        <AskStationButton />
        <StandInDock listening={false} />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
    expect(setDockState).toHaveBeenCalledWith(true);
    expect(
      (screen.getByLabelText('Message') as HTMLTextAreaElement).value,
    ).toBe('');
    // The dock mounts and listens on a later frame.
    view.rerender(
      <>
        <AskStationButton />
        <StandInDock listening />
      </>,
    );
    await act(async () => {
      while (frames.length > 0) frames.shift()?.(0);
    });
    expect(
      (screen.getByLabelText('Message') as HTMLTextAreaElement).value,
    ).toContain('system_status');
    expect(chatRequests()).toHaveLength(0);
    vi.useRealTimers();
  });
});

describe('a repeat Ask, decided by the pane that receives it', () => {
  const ask = () =>
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
  const composer = (name = 'Message') =>
    screen.getByLabelText(name) as HTMLTextAreaElement;

  test('keeps what the person edited in the open draft, focuses it, and still sends nothing', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    ask();
    fireEvent.change(composer(), { target: { value: 'Add a local model' } });
    ask();
    expect(composer().value).toBe('Add a local model');
    expect(document.activeElement).toBe(composer());
    expect(chatRequests()).toHaveLength(0);
    // The edited draft is still the person's to send.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(chatRequests()).toHaveLength(1);
    expect(JSON.parse(String(chatRequests()[0][1]?.body)).message).toBe(
      'Add a local model',
    );
  });

  test('keeps a draft that holds only an attachment: no seed, the attachment stays', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Attach to Message' }));
    expect(composer().value).toBe('');
    ask();
    expect(composer().value).toBe('');
    expect(screen.getByLabelText('Message attachments').textContent).toBe('1');
    expect(document.activeElement).toBe(composer());
    expect(chatRequests()).toHaveLength(0);
  });

  test('a draft the person had already open is kept too, never replaced by the seed', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_NEW_CHAT_EVENT, {
          detail: { initialPrompt: 'My own question' },
          cancelable: true,
        }),
      );
    });
    expect(composer().value).toBe('My own question');
    ask();
    expect(composer().value).toBe('My own question');
    expect(chatRequests()).toHaveLength(0);
  });

  test('an open draft that is empty has nothing to lose, so Ask fills it', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_NEW_CHAT_EVENT, {
          detail: { initialPrompt: '', selection: { context: '__global__' } },
          cancelable: true,
        }),
      );
    });
    expect(composer().value).toBe('');
    ask();
    expect(composer().value).toContain('system_status');
    expect(chatRequests()).toHaveLength(0);
  });

  test('with no draft open it opens the seed as before', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    ask();
    expect(composer().value).toContain('system_status');
  });

  test('with two panes, each decides from its own draft: the edited one keeps its edit and the empty one is filled', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock name="First" />
        <StandInDock name="Second" />
      </>,
    );
    // Both panes have a draft open; only the first holds anything.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_NEW_CHAT_EVENT, {
          detail: { selection: { context: '__global__' } },
          cancelable: true,
        }),
      );
    });
    fireEvent.change(composer('First'), {
      target: { value: 'First pane edit' },
    });
    expect(composer('Second').value).toBe('');
    ask();
    expect(composer('First').value).toBe('First pane edit');
    expect(composer('Second').value).toContain('system_status');
    expect(chatRequests()).toHaveLength(0);
  });

  test('clearing one pane never lets Ask overwrite another pane’s edit', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock name="First" />
        <StandInDock name="Second" />
      </>,
    );
    act(() => {
      window.dispatchEvent(
        new CustomEvent(OPEN_NEW_CHAT_EVENT, {
          detail: { selection: { context: '__global__' } },
          cancelable: true,
        }),
      );
    });
    fireEvent.change(composer('First'), { target: { value: 'Keep me' } });
    fireEvent.change(composer('Second'), { target: { value: 'typed' } });
    fireEvent.change(composer('Second'), { target: { value: '' } });
    ask();
    expect(composer('First').value).toBe('Keep me');
    expect(chatRequests()).toHaveLength(0);
  });
});
