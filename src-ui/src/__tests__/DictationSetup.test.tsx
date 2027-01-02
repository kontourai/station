// @vitest-environment jsdom
/**
 * First microphone use through the real composers, voice context, device
 * settings store, recorder and SDK upload. Only the device (microphone,
 * recorder) and the network are doubles, so each test can say which Station
 * was contacted and what reached the draft.
 */

import { voiceRegistry } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatInputArea } from '../components/chat/ChatInputArea';
import { StartComposer } from '../components/chat-start/StartComposer';
import {
  appendDictation,
  useStartDictation,
} from '../components/chat-start/useStartDictation';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { VoiceProviderContext } from '../contexts/VoiceProviderContext';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { SPEECH_OFF, stationIdentity } from '../providers/voice/speechChoice';
import { findDialogWithControl } from './fixtures/dialog-with-control';

const at = vi.hoisted(() => ({
  id: 'a',
  epoch: 0,
  local: true as boolean,
  scope: undefined as unknown,
}));
const base = () => `http://station-${at.id}`;
/** The chat the one mounted reply composer is showing. */
const chat = { id: 'one', disabled: false, hidden: false };

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<object>()),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'local-speech', enabled: at.local }],
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({
    apiBase: `http://station-${at.id}`,
    connectionId: at.id,
  }),
  useHostRequestAuthorityScope: () => at.scope,
}));
vi.mock('../hooks/useServerCapabilities', () => ({
  useServerCapabilities: () => {},
}));
vi.mock('../hooks/useActiveStationName', () => ({
  // Both computers answer to one name: only identity may tell them apart.
  useActiveStationName: () => 'Studio',
}));
vi.mock('../contexts/NavigationContext', async (original) => ({
  ...(await original<object>()),
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../components/chat/FileAttachmentInput', () => ({
  FileAttachmentInput: () => null,
}));
vi.mock('../components/conversation-stats/ConversationStats', () => ({
  ContextPercentage: () => null,
}));

class Recorder {
  static isTypeSupported = () => true;
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['audio']) });
    this.onstop?.();
  }
}

const stopTrack = vi.fn();
const microphone = vi.fn();
const network = vi.fn();
const send = vi.fn();
type Component = 'ffmpeg' | 'speech-model' | 'speech-runtime';
let status: () => Response | Promise<Response>;
let transcribe: () => Promise<Response>;

function tools(
  missing: Component[] = [],
  extra: Partial<Record<Component, object>> = {},
) {
  return Response.json({
    success: true,
    data: {
      components: (
        ['ffmpeg', 'speech-model', 'speech-runtime'] as Component[]
      ).map((component) => ({
        component,
        version: 'v1',
        bytes: 1048576,
        resolution: missing.includes(component)
          ? { status: 'needs-consent', downloads: [] }
          : { status: 'ready', origin: 'host', paths: {} },
        ...extra[component],
      })),
    },
  });
}
const words = (text: string) =>
  Response.json({
    success: true,
    data: {
      status: 'transcribed',
      engine: { runtime: 'r', model: 'm' },
      durationMs: 1,
      segments: [{ startMs: 0, endMs: 1, text, tokens: [] }],
    },
  });
const requests = (path: string) =>
  network.mock.calls.filter(([url]) => String(url).endsWith(path));

function connect(id: string) {
  at.id = id;
  at.epoch += 1;
  const epoch = at.epoch;
  at.scope = {
    apiBase: base(),
    authorityKey: `${id}:${epoch}`,
    isCurrent: () => at.epoch === epoch,
  };
}
const choose = (stored: string) =>
  act(() => deviceSettingsStore.set('sttProvider', stored));
const boundTo = (id: string) =>
  `station-local@${stationIdentity(id, `env-${id}`)}`;

function Reply() {
  const [input, setInput] = useState('');
  const voice = useStartDictation((text) =>
    setInput((current) => appendDictation(current, text)),
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const props = {
    sessionId: chat.id,
    disabled: chat.disabled,
    input,
    attachments: [],
    textareaRef,
    fontSize: 14,
    dockHeight: 600,
    availableModels: [],
    slashCommands: [],
    onInputChange: setInput,
    onSend: send,
    onClearInput: () => setInput(''),
    updateFromInput: () => {},
    closeAll: () => {},
    voiceState: voice?.state,
    voiceSupported: voice?.supported,
    voiceUnsupportedReason: voice?.unsupportedReason,
    voiceError: voice?.error,
    onVoiceStart: voice?.onStart,
    onVoiceStop: voice?.onStop,
    onVoiceCancel: voice?.onCancel,
  };
  return (
    <ChatInputArea
      {...(props as unknown as ComponentProps<typeof ChatInputArea>)}
    />
  );
}
type StartProps = ComponentProps<typeof StartComposer>;
function Start() {
  const [prompt, setPrompt] = useState('');
  const voice = useStartDictation((text) =>
    setPrompt((current) => appendDictation(current, text)),
  );
  return <StartWith prompt={prompt} onPromptChange={setPrompt} voice={voice} />;
}
/** Home's form: the mic's chunk owns the dictation. */
function HomeStart() {
  const [prompt, setPrompt] = useState('');
  const latest = useRef('');
  latest.current = prompt;
  return (
    <StartWith
      prompt={prompt}
      onPromptChange={setPrompt}
      voice={{
        readDraft: () => latest.current,
        onDraft: setPrompt,
        hidden: chat.hidden,
      }}
    />
  );
}
function StartWith({
  prompt,
  onPromptChange,
  voice,
}: Pick<StartProps, 'prompt' | 'onPromptChange' | 'voice'>) {
  return (
    <StartComposer
      layout="draft"
      prompt={prompt}
      onPromptChange={onPromptChange}
      agent={
        {
          status: 'loading',
          needsSetup: false,
        } as unknown as ComponentProps<typeof StartComposer>['agent']
      }
      project={
        {
          status: 'ready',
          label: 'Demo',
          isGlobal: false,
        } as unknown as ComponentProps<typeof StartComposer>['project']
      }
      onOpenAgents={() => {}}
      onOpenProject={() => {}}
      canStart
      pending={false}
      onStart={send}
      voice={voice}
    />
  );
}

function app(Composer: () => React.ReactNode) {
  const client = new QueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: at.id,
          observation: { environmentId: `env-${at.id}` } as never,
        }}
      >
        <VoiceProviderContext>
          <Composer />
        </VoiceProviderContext>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, update: () => view.rerender(tree()) };
}
const mic = (name: string | RegExp) => screen.findByRole('button', { name });
// Not the unseen field that keeps what is typed right after Start.
const draft = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: (name) => name !== 'Next message',
  });
async function setup() {
  const { dialog } = await findDialogWithControl(
    'Set up dictation',
    'button',
    'Record',
  );
  return dialog;
}

/** The open list of services. It stands outside the dialog it belongs to. */
const row = (name: string) => screen.findByRole('menuitemradio', { name });
type Setup = ReturnType<typeof within>;
const picker = (dialog: Setup) =>
  dialog.findByRole('button', { name: /^Transcribe with, / });
async function pick(dialog: Setup, name: string) {
  fireEvent.click(await picker(dialog));
  fireEvent.click(await row(name));
}

/** Presses the ready microphone and waits until it records. */
async function record() {
  const before = microphone.mock.calls.length;
  fireEvent.click(await mic('Dictate message'));
  await waitFor(() => expect(microphone).toHaveBeenCalledTimes(before + 1));
  await screen.findByRole('button', { name: 'Discard recording' });
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  at.local = true;
  chat.id = 'one';
  chat.disabled = false;
  chat.hidden = false;
  connect('a');
  status = () => tools();
  transcribe = async () => words('hello there');
  stopTrack.mockReset();
  send.mockReset();
  microphone.mockReset().mockImplementation(async () => ({
    getTracks: () => [{ stop: stopTrack }],
  }));
  network.mockReset().mockImplementation(async (url: string) => {
    if (url.endsWith('/api/media-tools/status')) return status();
    if (url.endsWith('/api/transcription')) return transcribe();
    if (url.endsWith('/api/media-tools/download'))
      return Response.json({ success: true, data: { components: [] } });
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: microphone },
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media: string) => ({
      matches: false,
      media,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
  });
  setClientCredentialResolver(() => {
    const scope = at.scope as { apiBase: string; authorityKey: string };
    const epoch = at.epoch;
    return {
      credential: 'test',
      origin: base(),
      requestAuthority: { ...scope, isCurrent: () => at.epoch === epoch },
    };
  });
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

describe.each([
  ['an existing chat', Reply],
  ['a new chat', Start],
  ['Home', HomeStart],
])('first use from %s', (_name, Composer) => {
  test('setup, one consented download, Record, then editable words that are not sent', async () => {
    status = () => tools(['speech-model']);
    app(Composer);
    fireEvent.click(await mic('Set up dictation'));
    const dialog = within(await setup());
    fireEvent.click(await picker(dialog));
    const studio = await row('Studio');
    // Opening setup asks nothing of the microphone or the Station.
    expect(microphone).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();

    fireEvent.click(studio);
    expect(
      await dialog.findByText(/Recordings go to Studio and are transcribed/),
    ).toBeTruthy();
    const download = await dialog.findByRole('button', {
      name: 'Download 1.0 MiB on Studio',
    });
    expect(
      dialog.getByRole<HTMLButtonElement>('button', { name: 'Record' })
        .disabled,
    ).toBe(true);
    expect(requests('/download')).toHaveLength(0);

    status = () =>
      tools(['speech-model'], {
        'speech-model': {
          progress: { receivedBytes: 524288, totalBytes: 1048576 },
        },
      });
    fireEvent.click(download);
    fireEvent.click(download);
    expect(await dialog.findByText('0.5 MiB of 1.0 MiB')).toBeTruthy();
    expect(requests('/download')).toHaveLength(1);
    expect(JSON.parse(requests('/download')[0][1].body)).toEqual({
      consent: true,
      components: ['speech-model'],
    });

    status = () => tools();
    await waitFor(
      () => expect(dialog.getByText('Ready for dictation')).toBeTruthy(),
      { timeout: 4000 },
    );
    // Ready is not permission to listen: Record is its own press.
    expect(microphone).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(microphone).toHaveBeenCalledTimes(1));
    fireEvent.change(draft(), { target: { value: 'Typed first' } });
    await screen.findByRole('button', { name: 'Discard recording' });
    await act(async () => {});
    fireEvent.click(await mic('Dictate message'));
    await waitFor(() => expect(draft().value).toBe('Typed first hello there'));
    expect(requests('/api/transcription')).toHaveLength(1);
    fireEvent.change(draft(), { target: { value: 'Edited' } });
    expect(draft().value).toBe('Edited');
    expect(send).not.toHaveBeenCalled();
  });

  test('discarding a recording releases the microphone and uploads nothing', async () => {
    choose(boundTo('a'));
    app(Composer);
    await record();
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(stopTrack).toHaveBeenCalled();
    expect(await mic('Dictate message')).toBeTruthy();
    expect(requests('/api/transcription')).toHaveLength(0);
    expect(draft().value).toBe('');
  });
});

describe('the recipient', () => {
  test('a switch mid-upload discards the words, and returning does not revive them', async () => {
    let finish!: (response: Response) => void;
    transcribe = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    choose(boundTo('a'));
    const view = app(Reply);
    await record();
    fireEvent.click(await mic('Dictate message'));
    await waitFor(() => expect(requests('/api/transcription')).toHaveLength(1));
    connect('b');
    view.update();
    // Same provider id and display name, different computer.
    expect(await mic('Set up dictation')).toBeTruthy();
    connect('a');
    view.update();
    await act(async () => finish(words('private words')));
    expect(await mic('Dictate message')).toBeTruthy();
    expect(draft().value).toBe('');
    expect(
      requests('/api/transcription').map(([url]) => new URL(url).host),
    ).toEqual(['station-a']);
  });

  test('a choice saved before Stations were told apart is confirmed first', async () => {
    choose('station-local');
    app(Reply);
    fireEvent.click(await mic('Set up dictation'));
    const dialog = within(await setup());
    expect(
      await dialog.findByText(/Choose Studio again to confirm/),
    ).toBeTruthy();
    expect(microphone).not.toHaveBeenCalled();
    // The old choice is named, and Studio is not marked as chosen, until then.
    const service = await picker(dialog);
    expect(service.textContent).toBe('Station transcription, unavailable');
    fireEvent.click(service);
    const studio = await row('Studio');
    expect(studio.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(studio);
    expect(service.textContent).toBe('Studio');
    expect(deviceSettingsStore.get('sttProvider')).toBe(boundTo('a'));
    // It survives a reload, and still names only this Station.
    deviceSettingsStore.reloadFromStorage();
    expect(deviceSettingsStore.get('sttProvider')).toBe(boundTo('a'));
  });

  test.each([
    ['Off', () => choose(SPEECH_OFF)],
    [
      'the preview turning off',
      () => {
        at.local = false;
      },
    ],
  ])(
    '%s during a recording ends it with nothing uploaded',
    async (_n, act_) => {
      choose(boundTo('a'));
      const view = app(Reply);
      await record();
      act_();
      view.update();
      await waitFor(() => expect(stopTrack).toHaveBeenCalled());
      expect(await mic('Set up dictation')).toBeTruthy();
      expect(requests('/api/transcription')).toHaveLength(0);
      expect(draft().value).toBe('');
    },
  );

  test('Off refuses a plugin that reaches the provider directly; unset does not claim Off', async () => {
    app(Reply);
    await waitFor(() =>
      expect(voiceRegistry.getSTT('station-local')).toBeDefined(),
    );
    expect(deviceSettingsStore.get('sttProvider')).toBe('');
    choose(SPEECH_OFF);
    const provider = voiceRegistry.getSTT('station-local')!;
    act(() => provider.startListening());
    expect(provider.errorMessage).toContain('Dictation is off');
    expect(microphone).not.toHaveBeenCalled();
    // No choice yet: a plugin may use a service it asked for, until Off.
    choose('');
    act(() => provider.startListening());
    await waitFor(() => expect(microphone).toHaveBeenCalledTimes(1));
    await act(async () => {});
    choose(SPEECH_OFF);
    expect(provider.state).toBe('idle');
    expect(stopTrack).toHaveBeenCalled();
  });
});

describe('a press still waiting on the Station', () => {
  /** Presses the microphone and leaves its check of the tools unanswered. */
  async function pressAndHold(Composer: () => React.ReactNode) {
    let answer!: (response: Response) => void;
    status = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    choose(boundTo('a'));
    const view = app(Composer);
    fireEvent.click(await mic('Dictate message'));
    await mic('Cancel dictation');
    await waitFor(() => expect(requests('/status')).toHaveLength(1));
    return {
      ...view,
      answerReady: () =>
        act(async () => {
          status = () => tools();
          answer(tools());
        }),
    };
  }

  test.each<[string, (update: () => void) => void]>([
    [
      'another chat in the same composer',
      (update) => {
        chat.id = 'two';
        update();
      },
    ],
    [
      'Off, then the same service again',
      () => {
        choose(SPEECH_OFF);
        choose(boundTo('a'));
      },
    ],
    [
      'the composer closing and reopening to input',
      (update) => {
        chat.disabled = true;
        update();
        chat.disabled = false;
        update();
      },
    ],
    [
      'another Station and back',
      (update) => {
        connect('b');
        update();
        connect('a');
        update();
      },
    ],
    [
      'the preview turning off and on',
      (update) => {
        at.local = false;
        update();
        at.local = true;
        update();
      },
    ],
  ])('is dropped by %s', async (_name, change) => {
    const view = await pressAndHold(Reply);
    change(view.update);
    // The control stops waiting at once, before the old check answers.
    expect(await mic('Dictate message')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Cancel dictation' }),
    ).toBeNull();
    await view.answerReady();
    expect(microphone).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    // Only a new press records.
    await record();
    expect(microphone).toHaveBeenCalledTimes(1);
  });

  test('is dropped when its composer goes away', async () => {
    const view = await pressAndHold(Reply);
    view.unmount();
    await view.answerReady();
    expect(microphone).not.toHaveBeenCalled();
  });

  test.each([
    ['a new chat', Start],
    ['Home', HomeStart],
  ])('is dropped when %s starts without it', async (_name, Composer) => {
    const view = await pressAndHold(Composer);
    fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(await mic('Dictate message')).toBeTruthy();
    await view.answerReady();
    expect(microphone).not.toHaveBeenCalled();
    await record();
  });

  test('records when nothing about it changed', async () => {
    const view = await pressAndHold(Reply);
    view.update();
    await view.answerReady();
    await waitFor(() => expect(microphone).toHaveBeenCalledTimes(1));
  });
});

describe('Home, whose mic owns its dictation', () => {
  test('a recording outlives Start and a composer opened over it, then lands in the draft', async () => {
    choose(boundTo('a'));
    const view = app(HomeStart);
    await record();
    fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
    chat.hidden = true;
    view.update();
    await waitFor(() => expect(screen.queryByTestId('voice-orb')).toBeNull());
    expect(stopTrack).not.toHaveBeenCalled();
    chat.hidden = false;
    view.update();
    await mic('Discard recording');
    fireEvent.change(draft(), { target: { value: 'Typed since' } });
    fireEvent.click(await mic('Dictate message'));
    await waitFor(() => expect(draft().value).toBe('Typed since hello there'));
    expect(microphone).toHaveBeenCalledTimes(1);
  });

  test('a refused microphone is explained, and the next recording clears it', async () => {
    choose(boundTo('a'));
    app(HomeStart);
    microphone.mockRejectedValueOnce(
      new DOMException('Permission denied', 'NotAllowedError'),
    );
    fireEvent.click(await mic('Dictate message'));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    await record();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('leaving Home releases the microphone and uploads nothing', async () => {
    choose(boundTo('a'));
    const view = app(HomeStart);
    await record();
    view.unmount();
    expect(stopTrack).toHaveBeenCalled();
    await act(async () => {});
    expect(requests('/api/transcription')).toHaveLength(0);
  });
});

describe('a Station whose authority is not verified', () => {
  test('explains itself, sends nothing, and recovers without recording', async () => {
    at.scope = undefined;
    choose(boundTo('a'));
    const view = app(Reply);
    fireEvent.click(await mic('Set up dictation'));
    const dialog = within(await setup());
    expect(
      await dialog.findByText(
        'Reconnect or sign in to Studio before sending it recordings.',
      ),
    ).toBeTruthy();
    const service = await picker(dialog);
    fireEvent.click(service);
    expect(await row('Off')).toBeTruthy();
    expect(screen.queryByRole('menuitemradio', { name: 'Studio' })).toBeNull();
    fireEvent.click(service);
    const recordButton = dialog.getByRole<HTMLButtonElement>('button', {
      name: 'Record',
    });
    expect(recordButton.disabled).toBe(true);
    expect(voiceRegistry.getSTT('station-local')).toBeUndefined();
    expect(network).not.toHaveBeenCalled();

    connect('a');
    view.update();
    expect(await dialog.findByText('Ready for dictation')).toBeTruthy();
    expect(recordButton.disabled).toBe(false);
    expect(microphone).not.toHaveBeenCalled();
    fireEvent.click(recordButton);
    await waitFor(() => expect(microphone).toHaveBeenCalledTimes(1));
  });

  test('says why it is missing before any choice, and leaves other services alone', async () => {
    at.scope = undefined;
    const startListening = vi.fn();
    const release = voiceRegistry.registerSTT({
      id: 'elsewhere',
      name: 'Elsewhere',
      isSupported: true,
      state: 'idle',
      transcript: '',
      subscribe: () => () => {},
      startListening,
      stopListening: vi.fn(),
    });
    try {
      app(Reply);
      fireEvent.click(await mic('Set up dictation'));
      const dialog = within(await setup());
      expect(
        await dialog.findByText(
          'To transcribe on Studio, reconnect or sign in to it.',
        ),
      ).toBeTruthy();
      // Nothing is chosen yet, and Studio is not offered.
      const service = await picker(dialog);
      expect(service.textContent).toBe('Choose a service');
      fireEvent.click(service);
      const elsewhere = await row('Elsewhere');
      expect(
        screen.queryByRole('menuitemradio', { name: 'Studio' }),
      ).toBeNull();
      fireEvent.click(elsewhere);
      fireEvent.click(dialog.getByRole('button', { name: 'Record' }));
      expect(startListening).toHaveBeenCalledTimes(1);
      expect(network).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });
});

describe('readiness', () => {
  test('a check that fails after a ready one withdraws Record until it is answered', async () => {
    app(Reply);
    fireEvent.click(await mic('Set up dictation'));
    let dialog = within(await setup());
    await pick(dialog, 'Studio');
    await dialog.findByText('Ready for dictation');
    const canRecord = () =>
      !dialog.getByRole<HTMLButtonElement>('button', { name: 'Record' })
        .disabled;
    expect(canRecord()).toBe(true);

    let fail!: (reason: unknown) => void;
    status = () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      });
    fireEvent.click(dialog.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(canRecord()).toBe(false));
    status = () => Promise.reject(new TypeError('offline'));
    await act(async () => fail(new TypeError('offline')));
    await dialog.findByRole('button', { name: 'Retry' });
    expect(canRecord()).toBe(false);

    // The microphone asks again too, instead of trusting the older answer.
    fireEvent.click(
      dialog.getByRole('button', { name: 'Close dictation setup' }),
    );
    const asked = requests('/status').length;
    fireEvent.click(await mic('Dictate message'));
    dialog = within(await setup());
    expect(requests('/status').length).toBeGreaterThan(asked);
    const retry = await dialog.findByRole('button', { name: 'Retry' });
    expect(canRecord()).toBe(false);
    expect(microphone).not.toHaveBeenCalled();

    status = () => tools();
    fireEvent.click(retry);
    await dialog.findByText('Ready for dictation');
    await waitFor(() => expect(canRecord()).toBe(true));
    expect(microphone).not.toHaveBeenCalled();
  });

  test('someone who is not the operator can record from setup', async () => {
    status = () => Response.json({ success: false }, { status: 403 });
    app(Reply);
    fireEvent.click(await mic('Set up dictation'));
    const dialog = within(await setup());
    await pick(dialog, 'Studio');
    await dialog.findByText(/Only the operator can check or download it/);
    fireEvent.click(dialog.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(microphone).toHaveBeenCalledTimes(1));
  });

  test('a press made while the browser reports offline is answered now, not on reconnect', async () => {
    onlineManager.setOnline(false);
    choose(boundTo('a'));
    app(Reply);
    await record();
  });

  test.each([
    ['someone who is not the operator', 403],
    ['a Station whose status read fails', 500],
  ])('%s does not lose dictation', async (_name, code) => {
    status = () => Response.json({ success: false }, { status: code });
    choose(boundTo('a'));
    app(Reply);
    await record();
    fireEvent.click(await mic('Dictate message'));
    await waitFor(() => expect(draft().value).toBe('hello there'));
  });

  test('missing tools and an unreachable Station open setup before anything records', async () => {
    status = () => tools(['ffmpeg']);
    choose(boundTo('a'));
    const first = app(Reply);
    fireEvent.click(await mic('Dictate message'));
    expect(
      await within(await setup()).findByRole('button', {
        name: 'Download 1.0 MiB on Studio',
      }),
    ).toBeTruthy();
    first.unmount();
    status = () => Promise.reject(new TypeError('offline'));
    app(Reply);
    fireEvent.click(await mic('Dictate message'));
    expect(
      await within(await setup()).findByRole('button', { name: 'Retry' }),
    ).toBeTruthy();
    expect(microphone).not.toHaveBeenCalled();
    expect(requests('/download')).toHaveLength(0);
  });

  test('a failed download waits for Retry, and a switch leaves the consent behind', async () => {
    status = () =>
      tools(['speech-model'], { 'speech-model': { failure: 'network' } });
    choose(boundTo('a'));
    const view = app(Reply);
    fireEvent.click(await mic('Dictate message'));
    const dialog = within(await setup());
    expect(await dialog.findByText('Download to Studio failed')).toBeTruthy();
    expect(requests('/download')).toHaveLength(0);
    const retry = dialog.getByRole('button', { name: /^Retry 1\.0 MiB/ });
    connect('b');
    // The old button is still on screen: the SDK refuses its old authority.
    fireEvent.click(retry);
    await act(async () => {});
    view.update();
    await act(async () => {});
    expect(requests('/download')).toHaveLength(0);
    expect(
      screen.queryByRole('button', { name: /^Retry 1\.0 MiB/ }),
    ).toBeNull();
  });
});
