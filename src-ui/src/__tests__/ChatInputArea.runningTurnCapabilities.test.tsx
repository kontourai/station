// @vitest-environment jsdom

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type React from 'react';
import { useEffect } from 'react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { ChatInputArea } from '../components/chat/ChatInputArea';
import { useVoiceCallFold } from '../components/voice/voiceCallEntry';
import type { FileAttachment } from '../types';

// The paperclip's own component needs the preview provider; what this file
// proves is what the composer hands it, so the stub renders that decision as
// the button a person would meet. The real control is exercised in
// tests/composer-capabilities.spec.ts.
vi.mock('../components/chat/FileAttachmentInput', () => ({
  FileAttachmentInput: ({
    disabled,
    onFilesSelected,
  }: {
    disabled?: boolean;
    onFilesSelected: (files: File[]) => void;
  }) => (
    <button
      type="button"
      aria-label="Attach files"
      disabled={disabled}
      onClick={() => onFilesSelected([])}
    />
  ),
}));
vi.mock('../components/conversation-stats/ConversationStats', () => ({
  ContextPercentage: () => null,
}));

let phone = false;
// The composer loads the paperclip lazily; load it once up front so a slow
// first import does not decide the first test.
beforeAll(async () => {
  await import('../components/chat/FileAttachmentInput');
});
beforeEach(() => {
  phone = false;
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: phone && query.includes('max-width'),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      media: query,
      onchange: null,
    })),
  });
});

const FILE: FileAttachment = {
  id: 'file-1',
  name: 'notes.txt',
  type: 'text/plain',
  size: 12,
  data: 'data:text/plain;base64,aGVsbG8=',
};

function renderComposer(
  overrides: Partial<React.ComponentProps<typeof ChatInputArea>> = {},
) {
  const props = {
    input: '',
    attachments: [],
    textareaRef: { current: null },
    disabled: false,
    turnInFlight: true,
    busyFollowUp: 'queue',
    onQueueFollowUp: vi.fn(async () => {}),
    modelSupportsAttachments: true,
    fontSize: 14,
    dockHeight: 600,
    canModelSelect: false,
    availableModels: [],
    modelQuery: null,
    commandQuery: null,
    slashCommands: [],
    onInputChange: vi.fn(),
    onSend: vi.fn(async () => {}),
    onCancel: vi.fn(),
    onClearInput: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onClearAttachments: vi.fn(),
    onModelSelect: vi.fn(),
    onModelReset: vi.fn(),
    onModelClose: vi.fn(),
    onModelOpen: vi.fn(),
    onModelRuntimeOptionChange: vi.fn(),
    onApprovalModeChange: vi.fn(),
    onCommandSelect: vi.fn(async () => {}),
    onCommandClose: vi.fn(),
    onHistoryUp: vi.fn(),
    onHistoryDown: vi.fn(),
    updateFromInput: vi.fn(),
    closeAll: vi.fn(),
    voiceState: 'idle',
    voiceSupported: true,
    onVoiceStart: vi.fn(),
    onVoiceStop: vi.fn(),
    ...overrides,
  } as React.ComponentProps<typeof ChatInputArea>;
  render(<ChatInputArea {...props} />);
  return props;
}

describe('ChatInputArea: one capability contract while a turn runs', () => {
  test('unknown steering support explains Queue and retains the host diagnostic', async () => {
    renderComposer({
      // The picker is a choice about a draft; it appears once there is one.
      input: 'A follow-up',
      busyFollowUp: 'queue',
      busySteeringUnavailableReason:
        'Station couldn’t confirm steering support. Queue your message for the next turn.',
      busySteeringDiagnostic:
        'Steering unavailable: the host did not report a durability profile.',
    });
    const queue = screen.getByRole('button', { name: 'Send mode: Queue' });
    expect(queue.title).toBe(
      'Steering unavailable: the host did not report a durability profile.',
    );
    fireEvent.click(queue);
    expect(
      (
        await screen.findByRole<HTMLButtonElement>('button', {
          name: 'Steer this turn',
        })
      ).disabled,
    ).toBe(true);
    expect(
      screen.getByText(
        'Station couldn’t confirm steering support. Queue your message for the next turn.',
      ),
    ).toBeTruthy();
  });

  test.each([
    ['queue', 'Queueing…'],
    ['steer', 'Sending steer…'],
  ] as const)(
    'shows %s feedback while the request is pending',
    async (mode, status) => {
      let resolveRequest!: () => void;
      const request = new Promise<void>((resolve) => {
        resolveRequest = resolve;
      });
      renderComposer({
        input: 'A follow-up',
        busyFollowUp: 'steer',
        onQueueFollowUp: () => request,
        onSend: () => request,
      });
      if (mode === 'steer') {
        fireEvent.click(
          screen.getByRole('button', { name: 'Send mode: Queue' }),
        );
      }
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));

      expect(screen.getByText(status).getAttribute('role')).toBe('status');

      await act(async () => resolveRequest());
      expect(screen.queryByText(status)).toBeNull();
    },
  );

  test('dictation and the paperclip stay usable during a running turn', async () => {
    const props = renderComposer();
    const mic = screen.getByRole('button', { name: 'Dictate message' });
    expect((mic as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(mic);
    expect(props.onVoiceStart).toHaveBeenCalledTimes(1);
    const attach = await screen.findByRole(
      'button',
      { name: 'Attach files' },
      { timeout: 10_000 },
    );
    expect((attach as HTMLButtonElement).disabled).toBe(false);
  });

  test('a composer that cannot take input still refuses both', async () => {
    renderComposer({ disabled: true });
    expect(
      screen
        .getByRole('button', { name: 'Dictate message' })
        .getAttribute('aria-disabled'),
    ).toBe('true');
    expect(
      (
        screen.getByRole('button', {
          name: 'Attach files',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  test('files in a running turn’s draft wait, say why, and offer removal', () => {
    const props = renderComposer({ input: 'with a file', attachments: [FILE] });
    const composer = screen.getByRole('group', { name: 'Message composer' });
    expect(
      within(composer).getByText(
        'Files can’t be added to a running turn: Steer and Queue carry text only. Send when this turn ends, or remove them.',
      ),
    ).toBeTruthy();
    const send = screen.getByRole('button', { name: 'Send' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('textbox'), {
      key: 'Enter',
      ctrlKey: true,
    });
    expect(props.onQueueFollowUp).not.toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
    fireEvent.click(
      within(composer).getByRole('button', { name: 'Remove attachments' }),
    );
    expect(props.onClearAttachments).toHaveBeenCalledTimes(1);
  });

  test('on a host that queues files, a running turn’s draft with files queues', () => {
    const props = renderComposer({
      input: 'with a file',
      attachments: [FILE],
      busyQueueTakesFiles: true,
    });
    expect(screen.queryByText(/running turn/)).toBeNull();
    const send = screen.getByRole('button', { name: 'Send' });
    expect((send as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(send);
    expect(props.onQueueFollowUp).toHaveBeenCalledOnce();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  test('the same draft sends once no turn is running', () => {
    renderComposer({
      input: 'with a file',
      attachments: [FILE],
      turnInFlight: false,
    });
    expect(screen.queryByText(/running turn/)).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  test('an attachment’s own block outranks the running-turn reason', () => {
    renderComposer({
      input: 'with a file',
      attachments: [FILE],
      sendBlockedReason: 'An upload did not finish. Retry it or remove it.',
    });
    expect(
      screen.getByText('An upload did not finish. Retry it or remove it.'),
    ).toBeTruthy();
    expect(screen.queryByText(/running turn/)).toBeNull();
  });
});

describe('ChatInputArea: Stop beside the hidden Send', () => {
  const sendGroupOrder = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.chat-input__send-group > button, .chat-input__send-group > .chat-input__submit-controls',
      ),
    ].map((element) =>
      element.classList.contains('chat-input__submit-controls')
        ? 'submit'
        : (element.getAttribute('aria-label') ?? ''),
    );

  test('on a phone Stop follows the Send/Queue it waits beside', () => {
    phone = true;
    renderComposer();
    expect(sendGroupOrder()).toEqual(['submit', 'Stop the current turn']);
    expect(
      document
        .querySelector('.chat-input__submit-controls')
        ?.hasAttribute('data-concealed'),
    ).toBe(true);
  });

  test('on a desktop Stop leads, where Send is always shown', () => {
    renderComposer();
    expect(sendGroupOrder()).toEqual(['Stop the current turn', 'submit']);
  });
});

// The call's side of the fold contract, as `ChatVoiceCall` keeps it: offer
// itself where the composer folds, draw its own button where it does not.
function Call({ open }: { open: () => void }) {
  const offer = useVoiceCallFold();
  useEffect(() => {
    if (!offer) return;
    offer({ agentName: 'Aster', open });
    return () => offer(null);
  }, [offer, open]);
  return offer ? null : (
    <button type="button" onClick={open}>
      Talk
    </button>
  );
}

describe('ChatInputArea: one voice control on a phone', () => {
  test('a phone composer folds Talk behind the microphone', () => {
    phone = true;
    const open = vi.fn();
    const props = renderComposer({
      turnInFlight: false,
      voiceCall: <Call open={open} />,
    });
    expect(screen.queryByRole('button', { name: 'Talk' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Dictate message' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
    expect(props.onVoiceStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Talk with Aster' }));
    expect(open).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Voice' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Dictate' }));
    expect(props.onVoiceStart).toHaveBeenCalledTimes(1);
  });

  test('a phone composer with no call keeps one-tap dictation', () => {
    phone = true;
    const props = renderComposer({ turnInFlight: false });
    fireEvent.click(screen.getByRole('button', { name: 'Dictate message' }));
    expect(props.onVoiceStart).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('a desktop composer keeps Talk beside the dictation microphone', () => {
    const open = vi.fn();
    const props = renderComposer({
      turnInFlight: false,
      voiceCall: <Call open={open} />,
    });
    expect(screen.queryByRole('button', { name: 'Voice' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Talk' }));
    expect(open).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dictate message' }));
    expect(props.onVoiceStart).toHaveBeenCalledTimes(1);
  });
});

describe('ChatInputArea: Agent chip identity', () => {
  test('the route is its own part of the chip and stays in the accessible name', async () => {
    renderComposer({
      agentLabel: 'Codex · via model-proxy (home-server · Claude + Codex)',
      agentRoute: 'model-proxy (home-server · Claude + Codex)',
      turnInFlight: false,
      modelQuery: '',
    });
    const chip = document.querySelector<HTMLElement>(
      '.chat-input__settings > .agent-model-trigger',
    )!;
    // The chip's label drops the " · via …" suffix; its description keeps
    // the route as its own part.
    expect(chip.getAttribute('aria-label')).not.toContain('via');
    expect(chip.getAttribute('aria-description')).toContain(
      'Connection: model-proxy (home-server · Claude + Codex).',
    );
    // Agent & model names the route on its own line beside the engine.
    const search = await screen.findByRole('searchbox', {
      name: 'Search models',
    });
    const note = search
      .closest('[role="dialog"]')!
      .querySelector('.agent-model-picker__engine-note');
    expect(
      [...(note?.children ?? [])].map((part) => part.textContent),
    ).toContain('Connection: model-proxy (home-server · Claude + Codex)');
  });
});
