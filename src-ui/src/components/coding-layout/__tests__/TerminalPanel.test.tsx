/** @vitest-environment jsdom */

import { TerminalSessionError } from '@kontourai/station-sdk';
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
import {
  ActiveChatsProvider,
  activeChatsStore,
} from '../../../contexts/ActiveChatsContext';
import { chatDraftsStore } from '../../../contexts/chat-drafts-store';
import {
  NavigationProvider,
  navigationStore,
} from '../../../contexts/NavigationContext';
import { deviceSettingsStore } from '../../../lib/device-settings-store';
import { composeQuotedReply } from '../../../utils/quote-composition';
import { TerminalPanel } from '../TerminalPanel';

const restartFetch = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => new Response('{"success":true}')),
);
const { executeCodingCommand, store, FakeSession } = vi.hoisted(() => {
  type Listener = {
    output?(data: Uint8Array, sequence: number): void;
    reset?(): void;
    change?(session: unknown): void;
  };
  /** The renderer-facing session interface, driven by the test. */
  class FakeSession {
    static instances: FakeSession[] = [];
    terminalId: string | undefined;
    state = 'connecting';
    status: string | undefined;
    readOnly = false;
    error: import('@kontourai/station-sdk').TerminalSessionError | undefined;
    listeners = new Set<Listener>();
    write = vi.fn((_data: string) => this.state === 'ready');
    resize = vi.fn();
    cwd = vi.fn(async (): Promise<string | null> => '/workspace/live');
    restart = vi.fn(async () => ({ restartedAfterSeq: 4 }));
    close = vi.fn(async () => undefined);
    detach = vi.fn(() => {
      this.state = 'detached';
    });
    constructor(
      readonly target: { projectId: string; bindingKey: string },
      readonly intent: Record<string, unknown>,
    ) {
      this.terminalId = intent.terminalId as string | undefined;
      FakeSession.instances.push(this);
    }
    subscribe(listener: Listener) {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    }
    emit(patch: Partial<FakeSession>) {
      Object.assign(this, patch);
      for (const listener of this.listeners) listener.change?.(this);
    }
    output(text: string, sequence = 1) {
      for (const listener of this.listeners)
        listener.output?.(new TextEncoder().encode(text), sequence);
    }
  }
  const store = {
    failure: undefined as unknown,
    restart: vi.fn(),
    open: vi.fn(
      (target: FakeSession['target'], options: Record<string, unknown>) =>
        new FakeSession(target, { kind: 'open', ...options }),
    ),
    attach: vi.fn(
      (target: FakeSession['target'], terminalId: string) =>
        new FakeSession(target, { kind: 'attach', terminalId }),
    ),
  };
  return { executeCodingCommand: vi.fn(), store, FakeSession };
});

vi.mock('@kontourai/station-sdk', async (original) => ({
  TerminalSessionError: (
    await original<typeof import('@kontourai/station-sdk')>()
  ).TerminalSessionError,
  executeCodingCommand,
  authenticatedFetch: (...args: unknown[]) => restartFetch(...args),
}));
vi.mock('../terminalSessionStore', () => ({
  useTerminalSessionStore: () => store,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost', connectionId: 'direct-1' }),
}));
const phone = vi.hoisted(() => ({ on: false }));
vi.mock('../../../hooks/useIsMobile', async (original) => ({
  ...(await original<typeof import('../../../hooks/useIsMobile')>()),
  useIsMobile: () => phone.on,
}));

type ViewSessionLike = {
  subscribe(listener: {
    output(bytes: Uint8Array, kind: 'replay' | 'live'): void;
  }): () => void;
  write(bytes: Uint8Array): boolean;
};
type ViewProps = {
  session: ViewSessionLike | null;
  fontSize?: number;
  touchKeys?: boolean;
  screenReaderMode?: boolean;
  notices?: boolean;
  onAddToChat?(text: string): void;
};

/** What the reduced TerminalView received: its props and session output. */
const view = vi.hoisted(() => ({
  props: [] as unknown[],
  output: [] as [string, string][],
}));

// The public TerminalView, reduced to what the panel relies on: it renders
// the session it is given, as the real one does, and records what it saw.
vi.mock('@kontourai/station-sdk/terminal-view', async (original) => {
  const { useEffect } = await import('react');
  function FakeTerminalView(props: ViewProps) {
    view.props.push(props);
    useEffect(
      () =>
        props.session?.subscribe({
          output: (bytes, kind) =>
            view.output.push([new TextDecoder().decode(bytes), kind]),
        }),
      [props.session],
    );
    return null;
  }
  return {
    ...(await original<
      typeof import('@kontourai/station-sdk/terminal-view')
    >()),
    TerminalView: FakeTerminalView,
  };
});

function latestView(): ViewProps {
  const props = view.props.at(-1) as ViewProps | undefined;
  if (!props) throw new Error('TerminalView never rendered');
  return props;
}

/** Input as the view sends it: encoder bytes for the session. */
function typeInView(text: string): boolean {
  return latestView().session?.write(new TextEncoder().encode(text)) ?? false;
}

const originalScrollTo = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  'scrollTo',
);

const target = { projectId: 'project-a-id', bindingKey: 'project' };
const terminalId = '62b97fa1-b690-4d77-82b1-747dc86d3c11';

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: vi.fn(),
  });
  FakeSession.instances = [];
  view.props = [];
  view.output = [];
  store.failure = undefined;
  activeChatsStore.removeChat('chat-a');
  chatDraftsStore.clear('chat-a');
  activeChatsStore.initChat('chat-a');
  navigationStore.setActiveChat('chat-a');
  vi.stubGlobal('matchMedia', () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
});

afterEach(() => {
  phone.on = false;
  cleanup();
  activeChatsStore.removeChat('chat-a');
  chatDraftsStore.clear('chat-a');
  navigationStore.setActiveChat(null);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  if (originalScrollTo)
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo);
  else
    delete (HTMLElement.prototype as unknown as { scrollTo?: unknown })
      .scrollTo;
});

function renderTerminal(
  props: Partial<Parameters<typeof TerminalPanel>[0]> = {},
) {
  return render(
    <NavigationProvider>
      <ActiveChatsProvider>
        <TerminalPanel
          projectSlug="project-a"
          workingDir="/workspace"
          target={target}
          terminalId={terminalId}
          {...props}
        />
      </ActiveChatsProvider>
    </NavigationProvider>,
  );
}

async function connectTerminal() {
  await waitFor(() => expect(FakeSession.instances).toHaveLength(1));
  const session = FakeSession.instances[0]!;
  act(() => session.emit({ state: 'ready', status: 'running' }));
  return { session };
}

// The view owns the default size (larger on a phone), so the panel and a
// plugin's terminal never disagree on it.
test('leaves the glyph size to the view', () => {
  renderTerminal();
  expect(latestView().fontSize).toBeUndefined();
});

test('renders through the public TerminalView and leaves connection notices to the panel', async () => {
  renderTerminal();
  await connectTerminal();
  const props = latestView();
  expect(props.session).not.toBeNull();
  // The panel reports connection state with its own Reconnect action.
  expect(props.notices).toBe(false);
  expect(typeof props.onAddToChat).toBe('function');
});

test("screen reader mode follows this device's terminal setting, off by default", async () => {
  deviceSettingsStore.reset('terminalScreenReader');
  renderTerminal();
  await connectTerminal();
  expect(latestView().screenReaderMode).toBe(false);
  act(() => deviceSettingsStore.set('terminalScreenReader', true));
  try {
    expect(latestView().screenReaderMode).toBe(true);
  } finally {
    deviceSettingsStore.reset('terminalScreenReader');
  }
});

test('attaches an existing session by id and unmount detaches without closing it', async () => {
  const rendered = renderTerminal();
  const { session } = await connectTerminal();
  expect(store.attach).toHaveBeenCalledWith(target, terminalId);
  expect(store.open).not.toHaveBeenCalled();
  rendered.unmount();
  expect(session.detach).toHaveBeenCalledTimes(1);
  expect(session.close).not.toHaveBeenCalled();
});

test('a new tab asks the server for a session and reports its id once', async () => {
  const onOpened = vi.fn();
  renderTerminal({
    terminalId: undefined,
    viewKey: 'term-1',
    launch: { kind: 'agent', connectionId: 'claude', mode: 'code' },
    onOpened,
  });
  await waitFor(() => expect(store.open).toHaveBeenCalledTimes(1));
  // A program is named, never chosen: no executable, args or cwd leave here.
  expect(store.open).toHaveBeenCalledWith(target, {
    cols: 80,
    rows: 24,
    launch: { kind: 'agent', connectionId: 'claude', mode: 'code' },
  });
  const session = FakeSession.instances[0]!;
  act(() => session.emit({ terminalId, state: 'replaying' }));
  act(() => session.emit({ state: 'ready' }));
  expect(onOpened).toHaveBeenCalledTimes(1);
  expect(onOpened).toHaveBeenCalledWith(terminalId);
});

test('unowned saved history still yields a fresh shell', async () => {
  renderTerminal({
    terminalId: undefined,
    viewKey: 'term-1700000000000',
    legacyTerminalId: 'term-1700000000000',
  });
  await waitFor(() => expect(store.open).toHaveBeenCalledTimes(1));
  expect(store.open.mock.calls[0]![1]).toMatchObject({
    legacyTerminalId: 'term-1700000000000',
  });
  act(() =>
    FakeSession.instances[0]!.emit({
      state: 'failed',
      error: new TerminalSessionError('refused'),
    }),
  );
  await waitFor(() => expect(store.open).toHaveBeenCalledTimes(2));
  expect(store.open.mock.calls[1]![1]).not.toHaveProperty('legacyTerminalId');
  expect(screen.queryByText('Terminal access was refused.')).toBeNull();
});

test('session output reaches the view, typed input reaches the store, and exit is reported', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  act(() => session.output('hello from the shell'));
  expect(view.output).toContainEqual(['hello from the shell', 'live']);
  act(() => {
    expect(typeInView('ls\r')).toBe(true);
  });
  expect(session.write).toHaveBeenCalledWith('ls\r');
  act(() => session.emit({ status: 'exited' }));
  expect(screen.getByRole('alert').textContent).toContain(
    'The shell has exited.',
  );
});

test('a dropped connection shows reconnecting and an explicit reconnect starts a new view of the same session', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  act(() => session.emit({ state: 'reconnecting' }));
  expect(screen.getByRole('alert').textContent).toMatch(/reconnecting/i);
  act(() =>
    session.emit({
      state: 'failed',
      error: new TerminalSessionError('connection-lost'),
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect terminal' }));
  await waitFor(() => expect(store.attach).toHaveBeenCalledTimes(2));
  expect(store.attach.mock.calls[1]).toEqual([target, terminalId]);
  // Reattaching never replays typed input.
  expect(FakeSession.instances[1]!.write).not.toHaveBeenCalled();
});

test('a refused connection says what is wrong in the shared error state, with the way to try again', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  act(() =>
    session.emit({
      state: 'failed',
      error: new TerminalSessionError('raw-egress-unavailable'),
    }),
  );
  const failure = screen.getByRole('alert');
  // The shared error state: a title, the reason, one action.
  expect(failure.closest('.coding-terminal-connection')).not.toBeNull();
  expect(within(failure).getByText('Terminal unavailable')).toBeTruthy();
  expect(
    within(failure).getByText(
      'Terminals need a direct Station connection. Select a direct connection and try again.',
    ),
  ).toBeTruthy();
  fireEvent.click(
    within(failure).getByRole('button', { name: 'Reconnect terminal' }),
  );
  await waitFor(() => expect(store.attach).toHaveBeenCalledTimes(2));
});

test('a missing PTY backend swaps to the command executor with the server reason', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  act(() =>
    session.emit({
      state: 'failed',
      error: new TerminalSessionError(
        'pty-unavailable',
        'node-pty could not load on this host',
      ),
    }),
  );
  expect((await screen.findByRole('alert')).textContent).toContain(
    'node-pty could not load on this host',
  );
  expect(screen.getByPlaceholderText('Type a command...')).toBeTruthy();
});

test('the command executor leaves Space to its input, follows new output and keeps history in range', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  act(() =>
    session.emit({
      state: 'failed',
      error: new TerminalSessionError(
        'pty-unavailable',
        'node-pty could not load on this host',
      ),
    }),
  );
  const input = (await screen.findByPlaceholderText(
    'Type a command...',
  )) as HTMLInputElement;
  // `fireEvent` answers false when a handler cancelled the event, and a
  // cancelled Space keydown types nothing: `git status` became `gitstatus`.
  expect(fireEvent.keyDown(input, { key: ' ' })).toBe(true);

  const scrollTo = vi.mocked(HTMLElement.prototype.scrollTo);
  executeCodingCommand.mockResolvedValueOnce({ stdout: 'on branch main' });
  fireEvent.change(input, { target: { value: 'git status' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByText('on branch main')).toBeTruthy();
  const scrollsBeforeOutput = scrollTo.mock.calls.length;
  executeCodingCommand.mockResolvedValueOnce({ stdout: 'second run' });
  fireEvent.change(input, { target: { value: 'git log' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByText('second run')).toBeTruthy();
  expect(scrollTo.mock.calls.length).toBeGreaterThan(scrollsBeforeOutput);

  // Stepping below the newest entry stays there: one ArrowUp is the latest
  // command again.
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'ArrowUp' });
  expect(input.value).toBe('git log');
});

test('a broker route refusal explains that a direct Station connection is required', async () => {
  renderTerminal();
  await waitFor(() => expect(FakeSession.instances).toHaveLength(1));
  act(() =>
    FakeSession.instances[0]!.emit({
      state: 'failed',
      error: new TerminalSessionError('raw-egress-unavailable'),
    }),
  );
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Terminals need a direct Station connection',
  );
});

test('an attach-only view without a session id never opens a shell', async () => {
  renderTerminal({ terminalId: undefined, attachOnly: true });
  expect((await screen.findByRole('alert')).textContent).toContain(
    'This terminal session is unavailable.',
  );
  expect(store.open).not.toHaveBeenCalled();
});

test('scans one selection spanning two PTY reads without redacting the live terminal', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  const credential = ['ghp_', 'a'.repeat(36)].join('');
  const firstRead = `token=${credential.slice(0, 12)}`;
  const secondRead = credential.slice(12);
  act(() => session.output(firstRead, 1));
  act(() => session.output(secondRead, 2));

  // The view hands over its one complete selection.
  await act(async () =>
    latestView().onAddToChat?.(`${firstRead}${secondRead}`),
  );

  expect((await screen.findByRole('alert')).textContent).toContain(
    'Selection contains a credential',
  );
  // The live terminal still shows exactly what the shell wrote.
  expect(view.output.map(([text]) => text)).toEqual([firstRead, secondRead]);
  expect(chatDraftsStore.getQuotes('chat-a')).toEqual([]);
  expect(chatDraftsStore.get('chat-a')).toBe('');
});

test.each([
  { query: '', blocked: false },
  { query: '?port=43123&mode=debug#public', blocked: false },
  { query: `?port=43123&capability=${'C'.repeat(43)}`, blocked: true },
  { query: '?port=43123&password=private-value', blocked: true },
])(
  'native asset selection with query "$query" has credential refusal=$blocked',
  async ({ query, blocked }) => {
    renderTerminal();
    await connectTerminal();
    const selection = `http://station-plugin.localhost/api/plugins/demo/bundle.js${query}`;
    await act(async () => latestView().onAddToChat?.(selection));
    if (blocked) {
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Selection contains a credential',
      );
      expect(chatDraftsStore.getQuotes('chat-a')).toEqual([]);
    } else {
      await waitFor(() =>
        expect(chatDraftsStore.getQuotes('chat-a')).toMatchObject([
          { kind: 'terminal', excerpt: selection },
        ]),
      );
      expect(screen.queryByRole('alert')).toBeNull();
    }
  },
);

test('adds the selection as a terminal chip with the live directory, leaving the draft text and sending nothing', async () => {
  const dispatch = vi.fn();
  vi.stubGlobal('fetch', dispatch);
  activeChatsStore.updateChat('chat-a', { input: 'Keep this existing draft.' });
  chatDraftsStore.set('chat-a', 'Keep this existing draft.');
  renderTerminal();
  const { session } = await connectTerminal();

  await act(async () => latestView().onAddToChat?.('build failed'));

  await waitFor(() =>
    expect(chatDraftsStore.getQuotes('chat-a')).toEqual([
      {
        version: 1,
        kind: 'terminal',
        origin: expect.any(String),
        cwd: '/workspace/live',
        excerpt: 'build failed',
      },
    ]),
  );
  // The chip is sent with the next message as a fenced block.
  expect(
    composeQuotedReply(
      chatDraftsStore.get('chat-a'),
      chatDraftsStore.getQuotes('chat-a'),
    ),
  ).toBe(
    [
      'Keep this existing draft.',
      '',
      'Terminal output (working directory: "/workspace/live"):',
      '```',
      'build failed',
      '```',
    ].join('\n'),
  );
  expect(activeChatsStore.getSnapshot()['chat-a']?.input).toBe(
    'Keep this existing draft.',
  );
  expect(dispatch).not.toHaveBeenCalled();
  // The working directory came from the session, and nothing was typed.
  expect(session.cwd).toHaveBeenCalledTimes(1);
  expect(session.write).not.toHaveBeenCalled();
});

test('a script view starts each line at a bare line feed, across reads, and restarts its own session once it ends', async () => {
  const onRestarted = vi.fn();
  renderTerminal({
    command: true,
    attachOnly: true,
    ended: { message: 'check exited with code 3.' },
    onRestarted,
  });
  const { session } = await connectTerminal();
  act(() => session.output('checking...\nfound\r', 1));
  act(() => session.output('\nlast\n', 2));
  expect(view.output.map(([text]) => text).join('')).toBe(
    'checking...\r\nfound\r\nlast\r\n',
  );
  act(() => session.emit({ status: 'exited' }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'check exited with code 3.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
  await waitFor(() => expect(onRestarted).toHaveBeenCalledTimes(1));
  expect(session.restart).toHaveBeenCalledTimes(1);
  // The same view continues: the new run is running, so the notice goes.
  act(() => session.emit({ status: 'running' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a refused restart says why and keeps the ended notice', async () => {
  renderTerminal({
    command: true,
    attachOnly: true,
    ended: { message: 'check exited with code 3.' },
  });
  const { session } = await connectTerminal();
  session.restart.mockRejectedValue(new TerminalSessionError('refused'));
  act(() => session.emit({ status: 'exited' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Restart' }));
  await waitFor(() =>
    expect(
      screen
        .getAllByRole('alert')
        .map((alert) => alert.textContent)
        .join(' '),
    ).toContain('Terminal access was refused.'),
  );
  expect(screen.getByText('check exited with code 3.')).toBeTruthy();
  expect(session.restart).toHaveBeenCalledTimes(1);
});

test('a shell view passes its output through unchanged', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  act(() => session.output('a\nb', 1));
  expect(view.output.map(([text]) => text)).toEqual(['a\nb']);
});

test('a shell whose directory the host cannot read still adds its output, naming no directory', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  session.cwd.mockResolvedValue(null);
  await act(async () => latestView().onAddToChat?.('make: *** [all] Error 2'));
  await waitFor(() =>
    expect(chatDraftsStore.getQuotes('chat-a')).toEqual([
      {
        version: 1,
        kind: 'terminal',
        origin: expect.any(String),
        excerpt: 'make: *** [all] Error 2',
      },
    ]),
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(composeQuotedReply('', chatDraftsStore.getQuotes('chat-a'))).toBe(
    'Terminal output:\n```\nmake: *** [all] Error 2\n```',
  );
});

// "Reconnect terminal" only reattached to the shell that had exited.
test('an exited shell offers Restart shell, which restarts the same session', async () => {
  renderTerminal();
  const { session } = await connectTerminal();
  act(() => session.emit({ status: 'exited' }));
  expect(screen.getByRole('alert').textContent).toContain(
    'The shell has exited.',
  );
  expect(
    screen.queryByRole('button', { name: 'Reconnect terminal' }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Restart shell' }));
  // One restart path: the SDK session's, never a request of the panel's own.
  await waitFor(() => expect(session.restart).toHaveBeenCalledTimes(1));
  expect(restartFetch).not.toHaveBeenCalled();
  act(() => session.emit({ status: 'running' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  // The same session restarted: nothing reattached or opened.
  expect(store.attach).toHaveBeenCalledTimes(1);
  expect(store.open).not.toHaveBeenCalled();
});

test('a watch-only view of an exited shell offers no restart', async () => {
  renderTerminal({ readOnly: true });
  const { session } = await connectTerminal();
  act(() => session.emit({ status: 'exited' }));
  expect(screen.getByRole('alert').textContent).toContain(
    'The shell has exited.',
  );
  expect(screen.queryByRole('button', { name: 'Restart shell' })).toBeNull();
});

test('a read-only pane whose page already says how it ended shows no "shell has exited" card', async () => {
  renderTerminal({ readOnly: true, quietEnd: true });
  const { session } = await connectTerminal();
  act(() => session.emit({ status: 'exited' }));
  expect(screen.queryByText('The shell has exited.')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Restart shell' })).toBeNull();
});

// A deliberate design decision, approved by the design owner (slice 1.10): the
// phone key bar (Esc, Tab, arrows, Ctrl-C) does nothing in a pane nobody can
// type into, so no read-only pane shows it. That includes the Coding pane for a
// terminal a viewer can watch but not operate, which used to show the bar
// disabled. Both are pinned here so the change is explicit.
test.each([
  [
    'the installer pane (read-only, quiet end)',
    { readOnly: true, quietEnd: true },
  ],
  ['the watch-only Coding pane (read-only)', { readOnly: true }],
])('on a phone, %s shows no key bar', async (_name, props) => {
  phone.on = true;
  renderTerminal(props);
  await connectTerminal();
  expect(latestView().touchKeys).toBe(false);
});

test('a wide touchscreen exposes terminal keys without switching to phone layout', async () => {
  vi.stubGlobal('matchMedia', (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query === '(pointer: coarse)',
    }),
  );
  renderTerminal();
  await connectTerminal();
  expect(latestView().touchKeys).toBe(true);
});

test('on a phone, a pane that can be typed into still shows the key bar', async () => {
  phone.on = true;
  renderTerminal();
  await connectTerminal();
  expect(latestView().touchKeys).toBe(true);
});

test('the watch-only Coding pane keeps its shell-ended strip, which only the installer pane drops', async () => {
  renderTerminal({ readOnly: true });
  const { session } = await connectTerminal();
  act(() => session.emit({ status: 'exited' }));
  expect(screen.getByRole('alert').textContent).toContain(
    'The shell has exited.',
  );
});

// A watch-only pane dropped its session for reads as well as writes, so Add
// to chat always failed and file links ignored the shell's directory.
test('a watch-only view still adds a selection to chat', async () => {
  renderTerminal({ readOnly: true });
  const { session } = await connectTerminal();
  await act(async () => latestView().onAddToChat?.('tail of a log'));
  await waitFor(() =>
    expect(chatDraftsStore.getQuotes('chat-a')).toMatchObject([
      { kind: 'terminal', cwd: '/workspace/live', excerpt: 'tail of a log' },
    ]),
  );
  expect(session.cwd).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();

  // Without operate authority the server refuses the host path; the text
  // still goes, without one.
  chatDraftsStore.clear('chat-a');
  session.cwd.mockRejectedValueOnce(new Error('refused'));
  await act(async () => latestView().onAddToChat?.('second'));
  await waitFor(() =>
    expect(chatDraftsStore.getQuotes('chat-a')).toEqual([
      {
        version: 1,
        kind: 'terminal',
        origin: expect.any(String),
        excerpt: 'second',
      },
    ]),
  );
  expect(screen.queryByRole('alert')).toBeNull();
});
