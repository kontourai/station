/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SavedCitation } from '../../../utils/citations';

const native = vi.hoisted(() => ({
  has: false,
  available: [] as boolean[],
  labels: [] as string[],
  listener: null as null | (() => void),
}));
const pointer = vi.hoisted(() => ({ coarse: false }));
const quoteSource = vi.hoisted(() => ({
  read: vi.fn(async (_base: string, sessionId: string, turnId: string) => ({
    version: 1,
    sessionId,
    turnId,
    messageId: 'answer-1',
    text: 'source',
    revision: 'b'.repeat(64),
  })),
}));

vi.mock('../../../platform/native/cite-menu', () => ({
  hasNativeCiteMenu: () => native.has,
  setNativeCiteAvailable: (available: boolean, label: string) => {
    native.available.push(available);
    native.labels.push(label);
  },
  subscribeNativeCite: (listener: () => void) => {
    native.listener = listener;
    return () => {
      native.listener = null;
    };
  },
}));
const showToast = vi.hoisted(() => vi.fn());
vi.mock('../../../contexts/ToastContext', () => ({
  useToast: () => ({ showToast }),
}));
vi.mock('../../../hooks/useCoarsePointer', () => ({
  useCoarsePointer: () => pointer.coarse,
}));
vi.mock('@kontourai/station-sdk/quote-source', () => ({
  getAssistantQuoteSource: quoteSource.read,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'k',
    isCurrent: () => true,
  }),
}));

import { LocaleProvider } from '../../../i18n/LocaleContext';
import { pseudoLocalize } from '../../../i18n/pseudo';
import { CitationPill } from '../CitationPill';
import { CitationSelectionToolbar } from '../CitationSelectionToolbar';
import {
  captureCitableSelection,
  resolveCitationRange,
} from '../citation-selection';
import { htmlReplySelectionStore } from '../html-reply-selection';

function transcript() {
  document.body.innerHTML = `
    <div id="list">
      <div class="message" data-citation-scope="answer-1" data-citation-scope-session="chat-1" data-citation-scope-turn="turn-1">
        <div id="answer" data-citation-source="answer" data-citation-message="answer-1" data-citation-session="chat-1" data-citation-turn="turn-1">
          <p>First, <strong>retry</strong> the request.</p>
          <pre><button type="button">Copy</button><code>npm test</code></pre>
          <pre id="tool" data-citation-source="tool" data-citation-tool-call="call-9">exit 1: boom</pre>
          <p>Then report back.</p>
        </div>
      </div>
      <div class="message" data-citation-scope="user-2" data-citation-scope-session="chat-1">
        <div id="question" data-citation-source="message" data-citation-message="user-2" data-citation-session="chat-1"><p>Why did it fail?</p></div>
      </div>
    </div>`;
  return document.getElementById('list') as HTMLDivElement;
}

function select(
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number,
) {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
  return range;
}

const textOf = (selector: string) =>
  document.querySelector(selector)?.firstChild as Text;

beforeEach(() => {
  native.has = false;
  native.available = [];
  native.labels = [];
  native.listener = null;
  pointer.coarse = false;
  quoteSource.read.mockClear();
  Range.prototype.getBoundingClientRect = () =>
    ({
      top: 200,
      bottom: 220,
      left: 40,
      right: 140,
      width: 100,
      height: 20,
      x: 40,
      y: 200,
    }) as DOMRect;
  Element.prototype.getBoundingClientRect = () =>
    ({
      top: 0,
      bottom: 800,
      left: 0,
      right: 400,
      width: 400,
      height: 800,
      x: 0,
      y: 0,
    }) as DOMRect;
});

afterEach(() => {
  // Unmount first: a portalled toolbar must leave before the page is reset.
  cleanup();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
});

describe('capturing a selection', () => {
  test('reads only visible text, across inline markup, and records context', () => {
    const list = transcript();
    const first = document.querySelector('#answer p') as HTMLElement;
    select(
      first.firstChild as Text,
      0,
      first.lastChild as Text,
      ' the request'.length,
    );
    const captured = captureCitableSelection(window.getSelection(), list);
    expect(captured.ok && captured.selector.text).toBe(
      'First, retry the request',
    );
    expect(captured.ok && captured.region).toMatchObject({
      source: 'answer',
      messageId: 'answer-1',
      sessionId: 'chat-1',
      turnId: 'turn-1',
    });
  });

  test('table cells keep their words apart in the context and the cited text', () => {
    document.body.innerHTML = `<div id="list"><div data-citation-source="answer" data-citation-message="answer-t" data-citation-session="chat-1"><p id="lead">for rhythm</p><table><thead><tr><th>Column</th><th>Value</th></tr></thead><tbody><tr><td id="a">alpha</td><td id="v">1</td></tr></tbody></table></div></div>`;
    const list = document.getElementById('list') as HTMLElement;
    const lead = textOf('#lead');
    select(lead, 'for '.length, lead, 'for rhythm'.length);
    const captured = captureCitableSelection(window.getSelection(), list);
    expect(captured.ok && captured.selector.suffix).toBe(
      ' Column Value alpha 1 ',
    );
    // A selection across a row reads its cells as separate words.
    select(textOf('#a'), 0, textOf('#v'), 1);
    const row = captureCitableSelection(window.getSelection(), list);
    expect(row.ok && row.selector.text).toBe('alpha 1');
  });

  test('a selection that brushes a copy button still cites the highlighted words', () => {
    const list = transcript();
    const code = document.querySelector('#answer pre code') as HTMLElement;
    const button = document.querySelector('#answer pre button') as HTMLElement;
    select(
      button.firstChild as Text,
      0,
      code.firstChild as Text,
      'npm test'.length,
    );
    const captured = captureCitableSelection(window.getSelection(), list);
    expect(captured.ok && captured.selector.text).toBe('npm test');
  });

  test('tool output is its own source, naming its call and enclosing message', () => {
    const list = transcript();
    select(textOf('#tool'), 0, textOf('#tool'), 'exit 1'.length);
    const captured = captureCitableSelection(window.getSelection(), list);
    expect(captured.ok && captured.region).toMatchObject({
      source: 'tool',
      toolCallId: 'call-9',
      messageId: 'answer-1',
      turnId: 'turn-1',
    });
  });

  test('a selection spanning two messages is refused', () => {
    const list = transcript();
    const last = document.querySelectorAll('#answer p')[1] as HTMLElement;
    select(last.firstChild as Text, 0, textOf('#question p'), 3);
    expect(captureCitableSelection(window.getSelection(), list)).toEqual({
      ok: false,
      reason: 'across',
    });
  });

  test('the answer text skips its nested tool output, and a citation resolves back to a live range', () => {
    const list = transcript();
    const answer = document.getElementById('answer') as HTMLElement;
    const range = resolveCitationRange(answer, {
      text: 'report back',
      prefix: 'npm test Then ',
      suffix: '.',
      start: 0,
    });
    expect(range?.toString()).toBe('report back');
    expect(
      resolveCitationRange(answer, {
        text: 'boom',
        prefix: '',
        suffix: '',
        start: 0,
      }),
    ).toBeNull();
    expect(list).toBeTruthy();
  });
});

describe('CitationSelectionToolbar', () => {
  test('with a mouse, Cite reads the answer back and saves its revision', async () => {
    const list = transcript();
    const onCite = vi.fn();
    render(
      <CitationSelectionToolbar
        container={{ current: list }}
        sources={['answer']}
        onCite={onCite}
      />,
      { container: document.body.appendChild(document.createElement('div')) },
    );
    const first = document.querySelector('#answer p') as HTMLElement;
    act(() => {
      select(
        first.firstChild as Text,
        0,
        first.firstChild as Text,
        'First'.length,
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Cite' }));
    await waitFor(() => expect(onCite).toHaveBeenCalled());
    const [citation, via] = onCite.mock.calls[0] as [SavedCitation, string];
    expect(via).toBe('pointer');
    expect(quoteSource.read).toHaveBeenCalledWith(
      'http://station.test',
      'chat-1',
      'turn-1',
      expect.anything(),
    );
    expect(citation).toMatchObject({
      kind: 'citation',
      source: 'answer',
      text: 'First',
      revision: 'b'.repeat(64),
      origin: 'http://station.test',
    });
  });

  test('with answer sources only, a user message offers nothing', () => {
    const list = transcript();
    render(
      <CitationSelectionToolbar
        container={{ current: list }}
        sources={['answer']}
        onCite={vi.fn()}
      />,
      { container: document.body.appendChild(document.createElement('div')) },
    );
    act(() => {
      select(textOf('#question p'), 0, textOf('#question p'), 3);
    });
    expect(screen.queryByRole('button', { name: 'Cite' })).toBeNull();
  });

  test('in a phone browser, the offer is a pill above the composer once the selection settles', async () => {
    pointer.coarse = true;
    const list = transcript();
    const slot = document.body.appendChild(document.createElement('div'));
    const onCite = vi.fn();
    render(
      <>
        <CitationSelectionToolbar
          container={{ current: list }}
          sources={['answer', 'message', 'tool']}
          phoneOffers
          onCite={onCite}
        />
        <CitationPill />
      </>,
      { container: slot },
    );
    act(() => {
      select(textOf('#question p'), 0, textOf('#question p'), 'Why'.length);
    });
    // Not while the handles may still be moving.
    expect(slot.querySelector('button')).toBeNull();
    await waitFor(() =>
      expect(slot.querySelector('button')?.textContent).toBe('Cite selection'),
    );
    const pill = slot.querySelector('button');
    fireEvent.click(pill as HTMLButtonElement);
    await waitFor(() => expect(onCite).toHaveBeenCalled());
    expect(onCite.mock.calls[0][1]).toBe('touch');
    // A message that is not an answer needs no read-back.
    expect(quoteSource.read).not.toHaveBeenCalled();
    expect(onCite.mock.calls[0][0]).toMatchObject({
      source: 'message',
      text: 'Why',
    });
  });

  test('in a native app, the OS menu item is enabled for a citable selection and its tap cites', async () => {
    native.has = true;
    const list = transcript();
    const onCite = vi.fn();
    render(
      <CitationSelectionToolbar
        container={{ current: list }}
        sources={['answer', 'message', 'tool']}
        phoneOffers
        onCite={onCite}
      />,
      { container: document.body.appendChild(document.createElement('div')) },
    );
    act(() => {
      select(textOf('#tool'), 0, textOf('#tool'), 'exit 1'.length);
    });
    await waitFor(() => expect(native.available.at(-1)).toBe(true));
    expect(screen.queryByRole('button', { name: /Cite/u })).toBeNull();
    act(() => native.listener?.());
    await waitFor(() => expect(onCite).toHaveBeenCalled());
    expect(onCite.mock.calls[0]).toEqual([
      expect.objectContaining({
        source: 'tool',
        toolCallId: 'call-9',
        text: 'exit 1',
      }),
      'native',
    ]);
    act(() => {
      window.getSelection()?.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(native.available.at(-1)).toBe(false);
  });

  test('on touch the floating button sits below the selection, clear of the OS menu above it', async () => {
    const sizeOf = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return this.closest('.source-quote-selection')
        ? ({
            top: 0,
            bottom: 40,
            left: 0,
            right: 60,
            width: 60,
            height: 40,
            x: 0,
            y: 0,
          } as DOMRect)
        : sizeOf.call(this);
    };
    const toolbarTop = async (coarse: boolean) => {
      pointer.coarse = coarse;
      const list = transcript();
      render(
        <CitationSelectionToolbar
          container={{ current: list }}
          sources={['answer']}
          onCite={vi.fn()}
        />,
        { container: document.body.appendChild(document.createElement('div')) },
      );
      const first = document.querySelector('#answer p') as HTMLElement;
      act(() => {
        select(
          first.firstChild as Text,
          0,
          first.firstChild as Text,
          'First'.length,
        );
      });
      const cite = await screen.findByRole('button', { name: 'Cite' });
      const panel = cite.closest('.source-quote-selection') as HTMLElement;
      await waitFor(() => expect(panel.style.visibility).not.toBe('hidden'));
      const top = panel.style.top;
      cleanup();
      window.getSelection()?.removeAllRanges();
      document.body.innerHTML = '';
      return top;
    };
    // The selection spans 200–220px and the toolbar is 40px tall: 8px above
    // it with a mouse, 32px below it on touch, clear of the selection handles.
    expect(await toolbarTop(false)).toBe('152px');
    expect(await toolbarTop(true)).toBe('252px');
  });

  test('without phone offers, a phone or native app gets the floating button, not the pill or OS menu item', async () => {
    native.has = true;
    pointer.coarse = true;
    const list = transcript();
    const slot = document.body.appendChild(document.createElement('div'));
    render(
      <>
        <CitationSelectionToolbar
          container={{ current: list }}
          sources={['answer']}
          onCite={vi.fn()}
        />
        <CitationPill />
      </>,
      { container: slot },
    );
    const first = document.querySelector('#answer p') as HTMLElement;
    act(() => {
      select(
        first.firstChild as Text,
        0,
        first.firstChild as Text,
        'First'.length,
      );
    });
    expect(await screen.findByRole('button', { name: 'Cite' })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(screen.queryByRole('button', { name: 'Cite selection' })).toBeNull();
    expect(native.available).not.toContain(true);
  });

  test('a selection inside a visual reply is cited as the reply, with no read-back, and only with html sources', async () => {
    const list = transcript();
    const scope = list.querySelector<HTMLElement>(
      '[data-citation-scope="answer-1"]',
    )!;
    const frame = document.createElement('iframe');
    scope.appendChild(frame);
    const offer = () =>
      act(() =>
        htmlReplySelectionStore.set({
          frame,
          text: 'Quarterly',
          before: 'Report: ',
          after: ' activity rose',
          rect: new DOMRect(40, 300, 80, 20),
          at: Date.now() + 1,
        }),
      );
    const onCite = vi.fn();
    const view = render(
      <CitationSelectionToolbar
        container={{ current: list }}
        sources={['answer']}
        onCite={onCite}
      />,
      { container: document.body.appendChild(document.createElement('div')) },
    );
    offer();
    // With answer sources only, a visual reply is not citable.
    expect(screen.queryByRole('button', { name: 'Cite' })).toBeNull();
    view.rerender(
      <CitationSelectionToolbar
        container={{ current: list }}
        sources={['answer', 'message', 'tool', 'html']}
        onCite={onCite}
      />,
    );
    offer();
    fireEvent.click(await screen.findByRole('button', { name: 'Cite' }));
    await waitFor(() => expect(onCite).toHaveBeenCalled());
    expect(onCite.mock.calls[0][0]).toMatchObject({
      source: 'html',
      messageId: 'answer-1',
      sessionId: 'chat-1',
      turnId: 'turn-1',
      text: 'Quarterly',
      prefix: 'Report: ',
      suffix: ' activity rose',
    });
    expect(quoteSource.read).not.toHaveBeenCalled();
    // Citing clears the offer.
    expect(htmlReplySelectionStore.get()).toBeNull();
  });

  test('the native menu item shows the label the page reads from its catalog, in the UI language', async () => {
    native.has = true;
    const list = transcript();
    const toolbar = (
      <CitationSelectionToolbar
        container={{ current: list }}
        sources={['answer', 'message', 'tool']}
        phoneOffers
        onCite={vi.fn()}
      />
    );
    const view = render(<LocaleProvider>{toolbar}</LocaleProvider>, {
      container: document.body.appendChild(document.createElement('div')),
    });
    act(() => {
      select(textOf('#tool'), 0, textOf('#tool'), 'exit 1'.length);
    });
    await waitFor(() => expect(native.available.at(-1)).toBe(true));
    expect(native.labels.at(-1)).toBe('Cite');
    // The development pseudo-locale stands in for a translated UI.
    view.rerender(
      <LocaleProvider developmentLocale="en-XA">{toolbar}</LocaleProvider>,
    );
    await waitFor(() => expect(native.labels.at(-1)).not.toBe('Cite'));
    expect(native.available.at(-1)).toBe(true);
    expect(native.labels.at(-1)).toBe(pseudoLocalize('Cite'));
  });
});
