/**
 * @vitest-environment jsdom
 *
 * A prompt link opens a draft and sends nothing. The dock is stood in for by a
 * listener that behaves as the real one does at its boundary (the same
 * stand-in shape as `CustomizeAsk.transport.test.tsx`): it takes the intent,
 * puts `initialPrompt` in its composer, keeps a draft that already holds
 * something, and posts to `/api/orchestration/chat` only for
 * `startWithDefault` or its own Send. So a link that started a chat, or a host
 * that posted a turn itself, shows up as a chat request before Send. What the
 * real dock does with the same request is exercised against the real pane in
 * `ChatWorkspacePaneComposerDraft.test.tsx`.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  newChatIntentCarriesPayload,
  OPEN_NEW_CHAT_EVENT,
  readNewChatIntent,
} from '../lib/newChatIntent';

const state = vi.hoisted(() => ({
  previews: {
    isSuccess: true,
    data: [{ id: 'prompt-links', enabled: true }] as
      | Array<{ id: string; enabled: boolean }>
      | undefined,
  },
  projects: {
    projects: [] as Array<{ slug: string }>,
    isLoading: false,
    isConfirmedLoaded: true,
  },
}));
const setDockState = vi.hoisted(() => vi.fn());
const toasts = vi.hoisted(() => [] as string[]);
const fetchMock = vi.hoisted(() => vi.fn());

const previewReads = vi.hoisted(() => ({ count: 0 }));
vi.mock('@kontourai/station-sdk', () => ({
  useFeaturePreviewsQuery: () => {
    previewReads.count += 1;
    return state.previews;
  },
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => state.projects,
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ setDockState }),
}));
vi.mock('../contexts/ToastContext', () => ({
  toastStore: { show: (message: string) => toasts.push(message) },
}));

import { PromptLinkHost } from '../app-shell/PromptLinkHost';
import { PROJECT_LIST_WAIT_MS } from '../lib/promptLink';

function StandInDock({ listening = true }: { listening?: boolean }) {
  const [draft, setDraft] = useState('');
  const [selection, setSelection] = useState('');
  const [open, setOpen] = useState(false);
  const own = useRef({ open: false, text: '' });
  own.current = { open, text: draft };
  useEffect(() => {
    if (!listening) return;
    const onIntent = (event: Event) => {
      const intent = readNewChatIntent(event);
      event.preventDefault();
      const mine = own.current;
      if (
        mine.open &&
        (!newChatIntentCarriesPayload(intent) ||
          (intent.fillOnlyIfEmpty && mine.text.trim().length > 0))
      ) {
        intent.onDraftKept?.();
        return;
      }
      setOpen(true);
      setDraft(intent.initialPrompt ?? '');
      setSelection(JSON.stringify(intent.selection ?? null));
      if (intent.startWithDefault)
        void fetch('/api/orchestration/chat', { method: 'POST' });
    };
    window.addEventListener(OPEN_NEW_CHAT_EVENT, onIntent);
    return () => window.removeEventListener(OPEN_NEW_CHAT_EVENT, onIntent);
  }, [listening]);
  return (
    <div>
      <textarea
        aria-label="Message"
        value={draft}
        onChange={(event) => {
          setOpen(true);
          setDraft(event.target.value);
        }}
      />
      <output aria-label="Selection">{selection}</output>
      <button
        type="button"
        onClick={() =>
          void fetch('/api/orchestration/chat', { method: 'POST' })
        }
      >
        Send
      </button>
    </div>
  );
}

/** Go to `path` the way a pasted or clicked link does: only the fragment changes. */
function openAddress(path: string) {
  window.history.replaceState(null, '', path);
  act(() => {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

const page = (listening = true) => (
  <>
    <StandInDock listening={listening} />
    <PromptLinkHost />
  </>
);
const message = () => screen.getByLabelText<HTMLTextAreaElement>('Message');
const selection = () => screen.getByLabelText('Selection').textContent;
const link = (prompt: string, rest = '') =>
  `/?chat=keep#prompt=${encodeURIComponent(prompt)}${rest}`;

beforeEach(() => {
  state.previews = {
    isSuccess: true,
    data: [{ id: 'prompt-links', enabled: true }],
  };
  state.projects = { projects: [], isLoading: false, isConfirmedLoaded: true };
  toasts.length = 0;
  previewReads.count = 0;
  setDockState.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

/** Right-to-left override and zero-width space, by number so this file holds no invisible text. */
const RLO = String.fromCodePoint(0x202e);
const ZWSP = String.fromCodePoint(0x200b);

describe('opening a prompt link', () => {
  test('fills the draft, sends nothing, and takes the link out of the address', async () => {
    openAddress(link('Fix the build'));
    render(page());
    await waitFor(() => expect(message().value).toBe('Fix the build'));
    expect(window.location.hash).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
    // The rest of the address is left alone.
    expect(window.location.search).toBe('?chat=keep');
    expect(selection()).toBe('null');
    // Only the person's Send reaches Station.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('a link cannot ask for a start or choose an Agent', async () => {
    openAddress(link('hello', '&startWithDefault=true&agent=reviewer&send=1'));
    render(page());
    await waitFor(() => expect(message().value).toBe('hello'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(selection()).toBe('null');
  });

  test('a link pasted into an open page is read without a reload', async () => {
    render(page());
    await act(async () => {});
    expect(message().value).toBe('');
    openAddress(link('Pasted later'));
    await waitFor(() => expect(message().value).toBe('Pasted later'));
  });

  test('keeps whatever else the fragment held', async () => {
    openAddress(`${link('hello')}&station-message=m1`);
    render(page());
    await waitFor(() => expect(message().value).toBe('hello'));
    expect(window.location.hash).toBe('#station-message=m1');
  });

  test('uses the Project the link names when this Station has it', async () => {
    state.projects = {
      projects: [{ slug: 'api' }],
      isLoading: false,
      isConfirmedLoaded: true,
    };
    openAddress(link('hello', '&project=api'));
    render(page());
    await waitFor(() => expect(message().value).toBe('hello'));
    expect(selection()).toBe(JSON.stringify({ context: 'api' }));
    expect(toasts).toEqual([]);
  });

  test.each([
    ['this Station lacks', 'gone'],
    ['is not a readable name', `api${RLO}`],
  ])('a Project that %s is left out, with a notice', async (_case, name) => {
    state.projects = {
      projects: [{ slug: 'api' }],
      isLoading: false,
      isConfirmedLoaded: true,
    };
    openAddress(link('hello', `&project=${encodeURIComponent(name)}`));
    render(page());
    await waitFor(() => expect(message().value).toBe('hello'));
    expect(selection()).toBe('null');
    await waitFor(() =>
      expect(toasts).toEqual([
        "Couldn't use the link's Project. Choose one in the draft.",
      ]),
    );
  });

  test('waits for a loading Project list, with the link already out of the address', async () => {
    state.projects = {
      projects: [],
      isLoading: true,
      isConfirmedLoaded: false,
    };
    openAddress(link('hello', '&project=api'));
    const view = render(page());
    await act(async () => {});
    expect(message().value).toBe('');
    // Read once: nothing is left to be copied onto a later address.
    expect(window.location.hash).toBe('');
    state.projects = {
      projects: [{ slug: 'api' }],
      isLoading: false,
      isConfirmedLoaded: true,
    };
    view.rerender(page());
    await waitFor(() => expect(message().value).toBe('hello'));
    expect(selection()).toBe(JSON.stringify({ context: 'api' }));
  });

  test('a Project list that never loads holds the link only so long, then the draft opens without the Project', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      // Not loading and not loaded: not asked for yet, or failed.
      state.projects = {
        projects: [{ slug: 'api' }],
        isLoading: false,
        isConfirmedLoaded: false,
      };
      openAddress(link('hello', '&project=api'));
      render(page());
      await act(async () => {});
      expect(message().value).toBe('');
      await act(async () => {
        vi.advanceTimersByTime(PROJECT_LIST_WAIT_MS - 1);
      });
      expect(message().value).toBe('');
      await act(async () => {
        vi.advanceTimersByTime(2);
      });
      expect(message().value).toBe('hello');
      expect(selection()).toBe('null');
      expect(toasts).toEqual([
        "Couldn't use the link's Project. Choose one in the draft.",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('says when the text was changed to be fully visible', async () => {
    openAddress(link(`run${RLO} tests`));
    render(page());
    await waitFor(() => expect(message().value).toBe('run tests'));
    await waitFor(() =>
      expect(toasts).toEqual([
        "Hidden characters or long gaps were removed from this link's text.",
      ]),
    );
  });

  test('says how many lines a draft has when the box cannot show them all', async () => {
    openAddress(link('Fix the typo\n\n\nthen delete the branch'));
    render(page());
    await waitFor(() =>
      expect(message().value).toBe('Fix the typo\n\n\nthen delete the branch'),
    );
    await waitFor(() =>
      expect(toasts).toEqual([
        "This link's draft has 4 lines. Read all of it before you start.",
      ]),
    );
  });

  test('a long draft that was also cleaned gets one notice about its text, not two', async () => {
    // Forty line breaks between two sentences: shortened to two blank lines.
    openAddress(
      link('Fix the typo', `${'%0A'.repeat(40)}then%20delete%20the%20branch`),
    );
    render(page());
    await waitFor(() =>
      expect(toasts).toEqual([
        "Hidden text was removed from this link's draft. Read all 4 lines first.",
      ]),
    );
  });

  test('says nothing about length for a draft the box shows whole', async () => {
    openAddress(link('Fix the typo\nthen run the tests'));
    render(page());
    await waitFor(() =>
      expect(message().value).toBe('Fix the typo\nthen run the tests'),
    );
    await act(async () => {});
    expect(toasts).toEqual([]);
  });

  test('keeps a draft the person already has open, and says only that', async () => {
    render(page());
    fireEvent.change(message(), { target: { value: 'My own words' } });
    // The link would also have earned the other two notices; neither applies
    // to a draft that was not filled.
    openAddress(link(`From${RLO} a link`, '&project=gone'));
    await waitFor(() =>
      expect(toasts).toEqual([
        'Kept your open draft. Clear it, then open the link again.',
      ]),
    );
    expect(message().value).toBe('My own words');
    expect(window.location.hash).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses text that is too long, without opening a draft', async () => {
    openAddress(`/#prompt=${'a'.repeat(8001)}`);
    render(page());
    await waitFor(() =>
      expect(toasts).toEqual([
        "This link's text is too long to open as a draft.",
      ]),
    );
    expect(message().value).toBe('');
    expect(window.location.hash).toBe('');
  });

  test('a link with no readable text opens nothing and says nothing', async () => {
    openAddress(link(`${ZWSP} ${RLO}`));
    render(page());
    await waitFor(() => expect(window.location.hash).toBe(''));
    await act(async () => {});
    expect(message().value).toBe('');
    expect(toasts).toEqual([]);
    expect(setDockState).not.toHaveBeenCalled();
  });

  test('shows Chat when no dock is listening, then hands the draft over', async () => {
    openAddress(link('hello'));
    const view = render(page(false));
    await waitFor(() => expect(setDockState).toHaveBeenCalledWith(true));
    expect(message().value).toBe('');
    view.rerender(page(true));
    await waitFor(() => expect(message().value).toBe('hello'));
    expect(setDockState).toHaveBeenCalledTimes(1);
  });

  test('when no dock ever takes it, Station says so once', async () => {
    // Every frame at once, so the wait for a dock runs out inside the test.
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0));
      return 0;
    });
    openAddress(link('hello'));
    render(page(false));
    await waitFor(() =>
      expect(toasts).toEqual(["Couldn't open Chat. Open the link again."]),
    );
    expect(message().value).toBe('');
    // Another look at the address does not ask again: the link was read once.
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await act(async () => {});
    expect(toasts).toHaveLength(1);
    expect(setDockState).toHaveBeenCalledTimes(1);
  });

  test('a link that arrives while another is on its way has its turn', async () => {
    openAddress(link('First'));
    const view = render(page(false));
    await waitFor(() => expect(setDockState).toHaveBeenCalledWith(true));
    // The first draft is still waiting for a dock when a second link is opened.
    openAddress(link('Second'));
    expect(window.location.hash).toBe('');
    view.rerender(page(true));
    await waitFor(() => expect(message().value).toBe('First'));
    // The second is offered next; the dock now holds the first, so it is kept.
    await waitFor(() =>
      expect(toasts).toEqual([
        'Kept your open draft. Clear it, then open the link again.',
      ]),
    );
    expect(message().value).toBe('First');
  });

  test('an address the person moved on to is not rewritten when the draft lands', async () => {
    openAddress(link('hello'));
    const view = render(page(false));
    await waitFor(() => expect(setDockState).toHaveBeenCalledWith(true));
    // While the draft waits for a dock, the person opens something else.
    window.history.replaceState(null, '', '/projects/api#station-message=m1');
    view.rerender(page(true));
    await waitFor(() => expect(message().value).toBe('hello'));
    await act(async () => {});
    expect(window.location.pathname).toBe('/projects/api');
    expect(window.location.hash).toBe('#station-message=m1');
  });
});

test('a page without a link asks Station for nothing', async () => {
  window.history.replaceState(
    null,
    '',
    '/projects/api?chat=abc#station-message=m1',
  );
  render(page());
  await act(async () => {});
  expect(previewReads.count).toBe(0);
  expect(window.location.hash).toBe('#station-message=m1');
  // A link arriving later is still read.
  openAddress(link('hello'));
  await waitFor(() => expect(message().value).toBe('hello'));
  expect(previewReads.count).toBeGreaterThan(0);
});

describe('with the preview off or unread', () => {
  test('off: opens no draft and takes the link out of the address', async () => {
    state.previews = {
      isSuccess: true,
      data: [{ id: 'prompt-links', enabled: false }],
    };
    openAddress(link('hello', '&project=api'));
    render(page());
    await waitFor(() => expect(window.location.hash).toBe(''));
    await act(async () => {});
    expect(message().value).toBe('');
    expect(toasts).toEqual([]);
    expect(setDockState).not.toHaveBeenCalled();
    // Turning the preview on later does not bring an old link back.
    state.previews = {
      isSuccess: true,
      data: [{ id: 'prompt-links', enabled: true }],
    };
    act(() => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await act(async () => {});
    expect(message().value).toBe('');
  });

  test('not read, or the read failed: nothing opens until the previews are known', async () => {
    state.previews = { isSuccess: false, data: undefined };
    openAddress(link('hello'));
    const view = render(page());
    await act(async () => {});
    expect(message().value).toBe('');
    expect(setDockState).not.toHaveBeenCalled();
    state.previews = {
      isSuccess: true,
      data: [{ id: 'prompt-links', enabled: true }],
    };
    view.rerender(page());
    await waitFor(() => expect(message().value).toBe('hello'));
  });
});
