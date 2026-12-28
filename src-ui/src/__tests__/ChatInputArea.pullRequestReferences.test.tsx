// @vitest-environment jsdom

import type { PullRequestReference } from '@kontourai/station-contracts/pull-request-provider';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type React from 'react';
import { useRef, useState } from 'react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { ChatInputArea } from '../components/chat/ChatInputArea';
import { expandComposerMentions } from '../components/chat/composer-mention-wire';
import { parseComposerPullRequestReferences } from '../components/chat/composer-mentions';
import type { PullRequestReferenceTarget } from '../components/chat/PullRequestReferenceMenu';
import { useAutocompleteState } from '../hooks/useAutocompleteState';

const sdk = vi.hoisted(() => ({
  getPullRequestReferences: vi.fn(),
  getConversationPullRequestLinks: vi.fn(),
  linkConversationPullRequest: vi.fn(),
}));
vi.mock('@kontourai/station-sdk/conversation-pull-request-links', () => sdk);

vi.mock('../components/conversation-stats/ConversationStats', () => ({
  ContextPercentage: () => null,
}));
vi.mock('../components/chat/FileAttachmentInput', () => ({
  FileAttachmentInput: () => null,
}));
vi.mock('../components/ModelSelector', () => ({
  ModelSelectorAutocomplete: () => null,
}));
vi.mock('../components/voice/VoiceOrb', () => ({ VoiceOrb: () => null }));

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      media: '',
      onchange: null,
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
const target: PullRequestReferenceTarget = {
  projectSlug: 'station',
  sessionId: 'session-1',
  conversationId: 'conversation-1',
  requestScope: scope,
};
const repository = { owner: 'kontourai', name: 'station' };
const pr = (
  ref: string,
  title: string,
  extra: Partial<PullRequestReference> = {},
): PullRequestReference => ({
  provider: 'github',
  host: 'github.com',
  repository,
  ref,
  title,
  state: 'OPEN',
  url: `https://github.com/kontourai/station/pull/${ref}`,
  ...extra,
});
const available = (pullRequests: PullRequestReference[]) => ({
  available: true as const,
  provider: 'github',
  providerLabel: 'GitHub',
  host: 'github.com',
  repository,
  pullRequests,
});

function linksWith(...refs: Array<{ ref: string; title: string }>) {
  return {
    conversationId: 'conversation-1',
    observedAt: '2026-12-17T00:00:00.000Z',
    links: refs.map(({ ref, title }) => ({
      provider: 'github',
      host: 'github.com',
      repository,
      ref,
      source: 'explicit',
      observedAt: '2026-12-17T00:00:00.000Z',
      status: {
        state: 'current',
        title,
        pullRequestState: 'OPEN',
        url: `https://github.com/kontourai/station/pull/${ref}`,
      },
    })),
  };
}

function Composer({
  references = target,
  initial = '',
}: {
  references?: PullRequestReferenceTarget | null;
  initial?: string;
}) {
  const [input, setInput] = useState(initial);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { commandQuery, modelQuery, updateFromInput, closeCommand, closeAll } =
    useAutocompleteState();
  return (
    <ChatInputArea
      {...({
        agentSlug: 'station',
        messageCount: 0,
        attachments: [],
        disabled: false,
        turnInFlight: false,
        modelSupportsAttachments: true,
        fontSize: 14,
        dockHeight: 600,
        canModelSelect: true,
        availableModels: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }],
        slashCommands: [],
        onSend: vi.fn(async () => {}),
        onCancel: vi.fn(),
        onClearInput: vi.fn(),
        selectAttachmentFiles: vi.fn(async () => {}),
        attachmentError: null,
        onRemoveAttachment: vi.fn(),
        onAttachUnavailable: vi.fn(),
        onClearAttachments: vi.fn(),
        onModelSelect: vi.fn(),
        onModelReset: vi.fn(),
        onModelClose: vi.fn(),
        onModelOpen: vi.fn(),
        onModelRuntimeOptionChange: vi.fn(),
        onApprovalModeChange: vi.fn(),
        onCommandSelect: vi.fn(async () => {}),
        onHistoryUp: vi.fn(),
        onHistoryDown: vi.fn(),
        onShowStats: vi.fn(),
      } as unknown as React.ComponentProps<typeof ChatInputArea>)}
      sessionId="session-1"
      activeConversationId="conversation-1"
      mentionRequestScope={scope}
      mentionAuthority="station-stable"
      mentionProjectSlug={references?.projectSlug}
      pullRequestConversationId={references?.conversationId}
      input={input}
      textareaRef={textareaRef}
      onInputChange={setInput}
      commandQuery={commandQuery}
      modelQuery={modelQuery}
      updateFromInput={updateFromInput}
      onCommandClose={closeCommand}
      closeAll={closeAll}
    />
  );
}

function renderComposer(props: Parameters<typeof Composer>[0] = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <Composer {...props} />
    </QueryClientProvider>,
  );
  const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
  textarea.focus();
  return { textarea, queryClient };
}

function type(textarea: HTMLTextAreaElement, value: string) {
  fireEvent.change(textarea, {
    target: { value, selectionStart: value.length, selectionEnd: value.length },
  });
}

const optionTexts = () =>
  screen.getAllByRole('option').map((option) => option.textContent ?? '');

describe('# pull request references in the reply composer', () => {
  test('lists the chat’s linked pull requests before recent ones, each ranked', async () => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(
      linksWith({ ref: '7', title: 'Fix login' }),
    );
    sdk.getPullRequestReferences.mockResolvedValue(
      available([
        pr('12', 'Login screen polish'),
        pr('7', 'Fix login'),
        pr('9', 'Unrelated docs'),
      ]),
    );
    const { textarea } = renderComposer();
    type(textarea, 'See #');
    await screen.findByRole('listbox', { name: 'Pull requests' });
    await waitFor(() => expect(optionTexts()).toHaveLength(3));
    // Linked first (and not duplicated), then the recent list in its order.
    expect(optionTexts()[0]).toMatch(/^#7 Fix login · Linked to this chat/);
    expect(
      optionTexts()
        .slice(1)
        .map((text) => text.split(' ')[0]),
    ).toEqual(['#12', '#9']);
    expect(sdk.getPullRequestReferences).toHaveBeenCalledWith(
      'http://station.test',
      { project: 'station', thread: 'session-1' },
      expect.objectContaining({ requestScope: scope }),
    );

    type(textarea, 'See #log');
    await waitFor(() =>
      expect(optionTexts().map((text) => text.split(' ')[0])).toEqual([
        '#7',
        '#12',
      ]),
    );
  });

  test('looks up an exact number only when neither list has it', async () => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(linksWith());
    sdk.getPullRequestReferences.mockImplementation(
      async (_base: string, query: { ref?: string; search?: string }) =>
        query.ref === '4242'
          ? available([pr('4242', 'Old merged change', { state: 'MERGED' })])
          : query.ref
            ? available([])
            : available([pr('12', 'Recent change')]),
    );
    const { textarea } = renderComposer();
    type(textarea, '#12');
    await waitFor(() => expect(optionTexts()[0]).toMatch(/^#12 Recent change/));
    // Debounce passes without a lookup: 12 is already listed.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(
      sdk.getPullRequestReferences.mock.calls.filter(([, query]) => query.ref),
    ).toEqual([]);

    type(textarea, '#4242');
    await waitFor(() =>
      expect(optionTexts()[0]).toMatch(/^#4242 Old merged change · Merged/),
    );
    expect(
      sdk.getPullRequestReferences.mock.calls.filter(([, query]) => query.ref),
    ).toEqual([
      [
        'http://station.test',
        { project: 'station', thread: 'session-1', ref: '4242' },
        expect.anything(),
      ],
    ]);

    type(textarea, '#999');
    expect(await screen.findByText('No pull request #999')).toBeTruthy();
  });

  test('searches the forge after a pause in typing, not on every key', async () => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(linksWith());
    sdk.getPullRequestReferences.mockImplementation(
      async (_base: string, query: { search?: string }) =>
        query.search
          ? available([pr('3', 'Composer search ranking')])
          : available([pr('12', 'Recent change')]),
    );
    const { textarea } = renderComposer();
    type(textarea, '#c');
    type(textarea, '#co');
    type(textarea, '#com');
    await waitFor(() =>
      expect(optionTexts()[0]).toMatch(/^#3 Composer search ranking/),
    );
    const searches = sdk.getPullRequestReferences.mock.calls
      .map(([, query]) => query.search)
      .filter(Boolean);
    expect(searches).toEqual(['com']);
  });

  // #4834: a GitLab repository's menu, chip and link offer name merge
  // requests `!n`.
  test('a GitLab repository’s merge requests read !n in the menu, the chip and the offer', async () => {
    const gitlab = {
      provider: 'gitlab',
      host: 'gitlab.com',
      url: 'https://gitlab.com/kontourai/station/-/merge_requests/12',
    };
    sdk.getConversationPullRequestLinks.mockResolvedValue(linksWith());
    sdk.getPullRequestReferences.mockResolvedValue({
      ...available([pr('12', 'Recent change', gitlab)]),
      provider: 'gitlab',
      providerLabel: 'GitLab',
      host: 'gitlab.com',
    });
    const { textarea } = renderComposer();
    type(textarea, 'Look at #1');
    await screen.findByRole('listbox', { name: 'Merge requests' });
    await waitFor(() => expect(optionTexts()[0]).toMatch(/^!12 Recent change/));
    fireEvent.keyDown(textarea, { key: 'Enter' });
    // The draft names it as the chip does: `!12`, never `#12` (#4834).
    await waitFor(() => expect(textarea.value).toBe('Look at !12 '));
    const chip = await screen.findByRole('button', {
      name: 'Remove merge request reference !12',
    });
    expect(chip.textContent).toContain('!12 Recent change');
    expect(chip.getAttribute('title')).toBe(
      'kontourai/station!12 Recent change',
    );
    expect(
      (await screen.findByTestId('pull-request-link-offer')).textContent,
    ).toContain('Link !12 to this chat?');
  });

  test('while it reads a GitLab list the menu says merge requests (#4834)', async () => {
    const gitlabLinks = linksWith({ ref: '12', title: 'Linked change' });
    for (const link of gitlabLinks.links)
      Object.assign(link, { provider: 'gitlab', host: 'gitlab.com' });
    sdk.getConversationPullRequestLinks.mockResolvedValue(gitlabLinks);
    sdk.getPullRequestReferences.mockReturnValue(new Promise(() => {}));
    const { textarea } = renderComposer();
    type(textarea, 'Look at #');
    const menu = await screen.findByRole('listbox', { name: 'Merge requests' });
    expect(menu).toBeTruthy();
    const status = await screen.findByText('Finding merge requests…');
    expect(status.getAttribute('role')).toBe('status');
    expect(screen.queryByText('Finding pull requests…')).toBeNull();
  });

  test('selecting inserts a chip, sends a link and offers to link the chat', async () => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(linksWith());
    sdk.getPullRequestReferences.mockResolvedValue(
      available([pr('12', 'Recent change')]),
    );
    sdk.linkConversationPullRequest.mockResolvedValue({
      conversationId: 'conversation-1',
    });
    const { textarea } = renderComposer();
    type(textarea, 'Look at #1');
    await waitFor(() => expect(optionTexts()[0]).toMatch(/^#12/));
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(textarea.value).toBe('Look at #12 '));
    expect(screen.queryByRole('listbox', { name: 'Pull requests' })).toBeNull();
    expect(
      (
        await screen.findByRole('button', {
          name: 'Remove pull request reference #12',
        })
      ).textContent,
    ).toContain('12 Recent change');

    const offer = await screen.findByTestId('pull-request-link-offer');
    expect(offer.textContent).toContain('Link #12 to this chat?');
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() =>
      expect(screen.queryByTestId('pull-request-link-offer')).toBeNull(),
    );
    expect(sdk.linkConversationPullRequest).toHaveBeenCalledWith(
      'http://station.test',
      'conversation-1',
      {
        provider: 'github',
        host: 'github.com',
        repository,
        ref: '12',
      },
      { requestScope: scope },
    );
  });

  test('a linked choice offers nothing; Not now declines without writing', async () => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(
      linksWith({ ref: '7', title: 'Fix login' }),
    );
    sdk.getPullRequestReferences.mockResolvedValue(
      available([pr('12', 'Recent change')]),
    );
    const { textarea } = renderComposer();
    type(textarea, '#');
    await waitFor(() => expect(optionTexts()).toHaveLength(2));
    fireEvent.keyDown(textarea, { key: 'Tab' });
    await waitFor(() => expect(textarea.value).toBe('#7 '));
    expect(screen.queryByTestId('pull-request-link-offer')).toBeNull();

    type(textarea, '#7 and #');
    await waitFor(() => expect(optionTexts()).toHaveLength(2));
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(textarea.value).toBe('#7 and #12 '));
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(screen.queryByTestId('pull-request-link-offer')).toBeNull();
    expect(sdk.linkConversationPullRequest).not.toHaveBeenCalled();
  });

  test('typing before the caret restore runs keeps the caret where the person typed', async () => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(
      linksWith({ ref: '7', title: 'Fix login' }),
    );
    sdk.getPullRequestReferences.mockResolvedValue(available([]));
    // Hold the frame the choice queues until after the next keystroke.
    const frames: FrameRequestCallback[] = [];
    const raf = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
    try {
      const { textarea } = renderComposer();
      type(textarea, '#');
      await waitFor(() => expect(optionTexts()).toHaveLength(1));
      fireEvent.keyDown(textarea, { key: 'Tab' });
      await waitFor(() => expect(textarea.value).toBe('#7 '));
      type(textarea, '#7 and #');
      for (const frame of frames.splice(0)) frame(0);
      expect(textarea.selectionStart).toBe('#7 and #'.length);
    } finally {
      raf.mockRestore();
    }
  });

  test.each([
    [
      { available: false, reason: 'No remote', cause: 'no-remote' },
      "This chat's project has no repository remote.",
    ],
    [
      { available: false, reason: 'none', cause: 'no-provider' },
      'Station has no pull request provider for this repository.',
    ],
  ])('says why nothing can be listed: %o', async (answer, message) => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(linksWith());
    sdk.getPullRequestReferences.mockResolvedValue(answer);
    const { textarea } = renderComposer();
    type(textarea, '#');
    const listbox = await screen.findByRole('listbox', {
      name: 'Pull requests',
    });
    expect((await within(listbox).findByRole('status')).textContent).toBe(
      message,
    );
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });

  test('a Station with the preview off says how to turn it on', async () => {
    sdk.getConversationPullRequestLinks.mockResolvedValue(linksWith());
    sdk.getPullRequestReferences.mockRejectedValue(
      new StationHttpError(404, 'off', { code: 'feature_preview_disabled' }),
    );
    const { textarea } = renderComposer();
    type(textarea, '#');
    const listbox = await screen.findByRole('listbox', {
      name: 'Pull requests',
    });
    expect((await within(listbox).findByRole('status')).textContent).toBe(
      'Turn on the pull request references preview in Settings.',
    );
  });

  test('without the preview target, # is plain text and reads nothing', async () => {
    const { textarea } = renderComposer({
      references: null,
    });
    type(textarea, 'See #12');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(sdk.getPullRequestReferences).not.toHaveBeenCalled();
    expect(sdk.getConversationPullRequestLinks).not.toHaveBeenCalled();
    expect(textarea.value).toBe('See #12');
  });
});

describe('pull request reference tokens', () => {
  test('expand to a forge link when sent, and to text without a page', () => {
    const value =
      'See @[p:12|github|github.com|kontourai|station|https%3A%2F%2Fgithub.com%2Fkontourai%2Fstation%2Fpull%2F12|Recent] and @[p:3|gitlab|gitlab.com|group|repo||]';
    expect(parseComposerPullRequestReferences(value)).toHaveLength(2);
    expect(expandComposerMentions(value, null, 'station-stable')).toEqual({
      // #4834: GitLab numbers its merge request `!3`, GitHub its pull `#12`.
      text: 'See [#12](https://github.com/kontourai/station/pull/12) and group/repo!3',
    });
  });

  test('refuse a damaged token or a non-web link rather than send it', () => {
    expect(
      expandComposerMentions(
        'See @[p:12|github|github.com|o|r|javascript%3Aalert(1)|x]',
        null,
        'a',
      ),
    ).toEqual({
      error:
        'A saved pull request reference is damaged. Remove its visible token and choose the pull request again.',
    });
  });
});
