// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { URL as FileURL } from 'node:url';
import type {
  AttentionRequestReference,
  NeedsInputAttentionItem,
} from '@kontourai/station-contracts/attention';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { assert, beforeEach, expect, test, vi } from 'vitest';
import { PreviewProvider } from '../../../contexts/PreviewContext';
import { publishStationReachability } from '../../../hooks/useOwnFailure';
import { mountedDecisionSurfaces } from '../../../lib/custom-appearance/decision-surfaces';
import { NeedsInputReply } from '../NeedsInputReply';
import { STILL_MS } from '../still-before-allow';

const api = vi.hoisted(() => ({ context: vi.fn(), send: vi.fn() }));
vi.mock('@kontourai/station-sdk/input-reply', () => ({
  getInputReplyContext: api.context,
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  sendExecutionMessage: api.send,
}));
vi.mock('../../../contexts/ModelCapabilitiesContext', () => ({
  useModelImageSupport: () => 'unknown',
}));
vi.mock('../../../hooks/useComposerAttachments', async (importOriginal) => ({
  // Keep the module's pure helpers (hasUploadsInFlight); only the hook is faked.
  ...(await importOriginal<
    typeof import('../../../hooks/useComposerAttachments')
  >()),
  useComposerAttachments: () => ({
    selectFiles: vi.fn(),
    remove: vi.fn(),
    setError: vi.fn(),
  }),
}));
const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'answer-owner',
  isCurrent: () => true,
};
const reference: AttentionRequestReference = {
  threadId: 'session',
  requestId: 'request',
  requestEventId: 'opened',
};
const item: NeedsInputAttentionItem & {
  inputReference: AttentionRequestReference;
} = {
  id: 'needs_input:session',
  kind: 'needs_input',
  title: 'Which bucket?',
  createdAt: '2026-11-05T00:00:00Z',
  updatedAt: '2026-11-05T00:00:00Z',
  source: { threadId: 'session' },
  openHref: '/?chat=session',
  requestType: 'input',
  inputReference: reference,
};
function mount() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PreviewProvider>
        <NeedsInputReply item={item} scope={scope} />
      </PreviewProvider>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  api.context.mockReset().mockResolvedValue({
    state: 'open',
    reference,
    agentId: 'reviewer',
    conversationId: 'conversation',
    engineId: 'claude',
    capabilities: [],
  });
  api.send.mockReset();
});
test('an inline reply composer can grow inside an attention card', () => {
  const style = document.createElement('style');
  // jsdom has no mobile viewport. Apply the phone composer limits from index.css.
  const inlineStyles = readFileSync(
    new FileURL('../NeedsInputReply.css', import.meta.url),
    'utf8',
  );
  style.textContent = `.chat-input { max-height: 100%; overflow: hidden; }\n${inlineStyles}`;
  document.head.append(style);
  try {
    mount();
    const composer = screen.getByRole('textbox').closest('.chat-input');
    assert(composer);
    expect(getComputedStyle(composer).maxHeight).toBe('none');
    expect(getComputedStyle(composer).overflow).toBe('visible');
  } finally {
    style.remove();
  }
});

test('an answer can go on being written while the Station is away, and is sent only once it was asked again', async () => {
  mount();
  const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
  const send = () =>
    screen.getByRole('button', { name: 'Send answer' }) as HTMLButtonElement;
  await waitFor(() => expect(box().disabled).toBe(false));
  const first = box();
  fireEvent.change(first, { target: { value: 'The archive' } });
  await waitFor(() => expect(send().disabled).toBe(false));
  try {
    act(() => publishStationReachability(false, undefined, true));
    expect(send().disabled).toBe(true);
    expect(first.disabled).toBe(false);
    fireEvent.change(first, { target: { value: 'The archive bucket' } });

    let answer!: (value: unknown) => void;
    api.context.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    act(() => publishStationReachability(true));
    await waitFor(() => expect(api.context).toHaveBeenCalledTimes(2));
    // Being asked again: the same box, still open, and still nothing to send.
    expect(box()).toBe(first);
    expect(first.disabled).toBe(false);
    expect(send().disabled).toBe(true);
    await act(async () =>
      answer({
        state: 'open',
        reference,
        agentId: 'reviewer',
        conversationId: 'conversation',
        engineId: 'claude',
        capabilities: [],
      }),
    );
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(first.value).toBe('The archive bucket');
    expect(api.send).not.toHaveBeenCalled();
    // Its button has only just come back.
    fireEvent.click(send());
    expect(api.send).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, STILL_MS + 20));
    api.send.mockResolvedValueOnce({});
    fireEvent.click(send());
    await waitFor(() => expect(api.send).toHaveBeenCalledOnce());
    expect(api.send.mock.calls[0]?.[1]).toMatchObject({
      message: 'The archive bucket',
    });
  } finally {
    act(() => publishStationReachability(true));
  }
});

test('a question opened after an outage loads as always, and is answered at once', async () => {
  act(() => publishStationReachability(false, undefined, true));
  act(() => publishStationReachability(true));
  mount();
  expect(screen.queryByText('Answer when Station is back')).toBeNull();
  const draft = screen.getByRole('textbox');
  await waitFor(() => expect(draft.hasAttribute('disabled')).toBe(false));
  fireEvent.change(draft, { target: { value: 'Use staging' } });
  api.send.mockResolvedValueOnce({});
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  await waitFor(() => expect(api.send).toHaveBeenCalledOnce());
});

test('real shared composer locks an uncertain draft and retries the identical bound answer', async () => {
  let rejectSend!: (error: Error) => void;
  const first = new Promise<void>((_, reject) => {
    rejectSend = reject;
  });
  api.send.mockReturnValueOnce(first).mockResolvedValueOnce({});
  mount();
  const draft = screen.getByRole('textbox');
  await waitFor(() => expect(draft.hasAttribute('disabled')).toBe(false));
  expect(screen.queryByRole('button', { name: /^Agent & model/ })).toBeNull();
  fireEvent.change(draft, { target: { value: 'Use staging' } });
  // Custom CSS is held off while this decision is on screen.
  expect(mountedDecisionSurfaces()).toContain('needs-input-reply');
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  const sending = await screen.findByRole('button', { name: 'Sending…' });
  expect(sending.hasAttribute('disabled')).toBe(true);
  expect(
    screen.queryByRole('button', { name: 'Retry same answer' }),
  ).toBeNull();
  expect(api.send).toHaveBeenCalledTimes(1);
  rejectSend(new TypeError('private_machine_connection_reset'));
  const retry = await screen.findByRole('button', {
    name: 'Retry same answer',
  });
  await waitFor(() => expect(retry.hasAttribute('disabled')).toBe(false));
  expect(draft.hasAttribute('disabled')).toBe(true);
  expect((draft as HTMLTextAreaElement).value).toBe('Use staging');
  expect(document.body.textContent).not.toContain(
    'private_machine_connection_reset',
  );
  fireEvent.click(retry);
  await screen.findByText('Answer sent.');
  expect(api.send).toHaveBeenCalledTimes(2);
  expect(api.send.mock.calls[1]).toEqual(api.send.mock.calls[0]);
  expect(api.send.mock.calls[0]).toEqual([
    scope.apiBase,
    expect.objectContaining({
      message: 'Use staging',
      conversationId: 'conversation',
      expectedInputRequest: reference,
      clientTurnId: expect.any(String),
    }),
    { requestScope: scope },
  ]);
});
test('an input request can show a fixed model without offering a picker', async () => {
  api.context.mockResolvedValueOnce({
    state: 'open',
    reference,
    agentId: 'reviewer',
    conversationId: 'conversation',
    engineId: 'claude',
    modelId: 'review-model',
    capabilities: [],
  });
  mount();
  const identity = await screen.findByRole('button', {
    name: /Agent & model: Review Model/,
  });
  expect(identity.hasAttribute('disabled')).toBe(true);
  expect(identity.getAttribute('aria-description')).toContain(
    'can’t change the model',
  );
  expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(false);
});

test('a refused request read renders safe refusal copy and a real retry action', async () => {
  api.context.mockRejectedValueOnce(
    Object.assign(new Error('private_machine_scope'), {
      status: 403,
      stationEnvelope: true,
    }),
  );
  mount();
  await screen.findByText('Not sent');
  expect(document.body.textContent).not.toMatch(
    /private_machine_scope|could not be confirmed/i,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() =>
    expect(screen.getByRole('textbox').hasAttribute('disabled')).toBe(false),
  );
  expect(api.send).not.toHaveBeenCalled();
});

test('a definite refusal leaves the answer editable without an uncertainty warning', async () => {
  api.send.mockRejectedValueOnce(
    Object.assign(new Error('private_machine_scope'), {
      status: 403,
      stationEnvelope: true,
    }),
  );
  mount();
  const draft = screen.getByRole('textbox');
  await waitFor(() => expect(draft.hasAttribute('disabled')).toBe(false));
  fireEvent.change(draft, { target: { value: 'Use staging' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  await screen.findByText(/Review this answer, then send again/);
  expect(draft.hasAttribute('disabled')).toBe(false);
  expect((draft as HTMLTextAreaElement).value).toBe('Use staging');
  expect(
    screen.queryByRole('button', { name: 'Retry same answer' }),
  ).toBeNull();
  expect(document.body.textContent).not.toMatch(
    /private_machine_scope|could not confirm|send it twice/i,
  );
});
