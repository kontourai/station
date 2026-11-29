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
  publishDockNewChatDraftOpen,
  publishDockNewChatDraftText,
} from '../components/chat-dock/dockNewChatDraftPresence';
import {
  newChatIntentCarriesPayload,
  OPEN_NEW_CHAT_EVENT,
  readNewChatIntent,
} from '../lib/newChatIntent';

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  engines: [] as unknown[],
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
 * The dock at its boundary: a composer fed by the new-chat intent, answering
 * a request as `ChatDock.requestNewChat` does. A plain "show me New chat"
 * with a draft open reveals and focuses that draft and keeps its text; a
 * request that carries something replaces the draft (the dock has no
 * confirmation for that). It publishes whether a draft is open, as the dock
 * does, and whether it holds text. The real dock is not mounted here: it is a five-thousand-line
 * component that needs the navigation, region, orchestration and pane
 * providers, so the live run against the real dock is the evidence for what it
 * does.
 */
function StandInDock({ listening = true }: { listening?: boolean }) {
  const [draft, setDraft] = useState('');
  const [agent, setAgent] = useState<string | undefined>();
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    publishDockNewChatDraftOpen(open);
    return () => publishDockNewChatDraftOpen(false);
  }, [open]);
  // The composer reports its text, as the dock's draft does.
  useEffect(() => {
    if (open) publishDockNewChatDraftText(draft);
  }, [open, draft]);
  useEffect(() => {
    if (!listening) return;
    const onIntent = (event: Event) => {
      const intent = readNewChatIntent(event);
      event.preventDefault();
      if (openRef.current && !newChatIntentCarriesPayload(intent)) {
        box.current?.focus();
        return;
      }
      openRef.current = true;
      setOpen(true);
      const slug = intent.selection?.agentSlug;
      setDraft(intent.initialPrompt ?? '');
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
        aria-label="Message"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <output aria-label="Agent">{agent ?? ''}</output>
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

describe('a repeat Ask', () => {
  const ask = () =>
    fireEvent.click(
      screen.getByRole('button', { name: 'Ask Station to set something up' }),
    );
  const composer = () =>
    screen.getByLabelText('Message') as HTMLTextAreaElement;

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

  test('a draft the person had already open is kept too, never replaced by the seed', () => {
    render(
      <>
        <AskStationButton />
        <StandInDock />
      </>,
    );
    // Their own draft opens the dock first (a bare New chat).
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
});
