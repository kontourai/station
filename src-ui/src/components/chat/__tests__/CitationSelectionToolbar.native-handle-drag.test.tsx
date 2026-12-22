/** @vitest-environment jsdom */
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({
  has: true,
  available: [] as boolean[],
}));
const pointer = vi.hoisted(() => ({ coarse: true }));

vi.mock('../../../platform/native/cite-menu', () => ({
  hasNativeCiteMenu: () => native.has,
  setNativeCiteAvailable: (available: boolean) => {
    native.available.push(available);
  },
  subscribeNativeCite: () => () => {},
}));
vi.mock('../../../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('../../../hooks/useCoarsePointer', () => ({
  useCoarsePointer: () => pointer.coarse,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'k',
    isCurrent: () => true,
  }),
}));

import { CitationPill } from '../CitationPill';
import { CitationSelectionToolbar } from '../CitationSelectionToolbar';

/**
 * A drag of an iOS selection handle reaches the page as a touchstart and a
 * run of selectionchange events, with no touchend or touchcancel: UIKit's
 * handle gesture takes the touch. Measured on an iOS 27.2 simulator.
 */
function transcript() {
  document.body.innerHTML = `
    <div id="list">
      <div class="message" data-citation-scope="answer-1" data-citation-scope-session="chat-1" data-citation-scope-turn="turn-1">
        <div id="answer" data-citation-source="answer" data-citation-message="answer-1" data-citation-session="chat-1" data-citation-turn="turn-1">
          <p id="line">It streams in small pieces so you can watch the transcript grow.</p>
        </div>
      </div>
    </div>`;
  return document.getElementById('list') as HTMLDivElement;
}

function select(endOffset: number) {
  const text = document.getElementById('line')?.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, 'It streams in small '.length);
  range.setEnd(text, endOffset);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.dispatchEvent(new Event('selectionchange'));
}

/** A long-press that selects a word, then a handle drag that never ends. */
async function longPressThenDragHandle() {
  act(() => {
    document.dispatchEvent(new Event('touchstart'));
    select('It streams in small pieces'.length);
    document.dispatchEvent(new Event('touchend'));
  });
  await waitFor(() => expect(native.available.at(-1)).toBe(true));
  act(() => {
    document.dispatchEvent(new Event('touchstart'));
  });
  for (const end of [
    30,
    34,
    38,
    'It streams in small pieces so you can watch'.length,
  ]) {
    act(() => select(end));
  }
  expect(native.available.at(-1)).toBe(false);
}

const rangeRect = Object.getOwnPropertyDescriptor(
  Range.prototype,
  'getBoundingClientRect',
);
const elementRect = Object.getOwnPropertyDescriptor(
  Element.prototype,
  'getBoundingClientRect',
);

beforeEach(() => {
  native.has = true;
  native.available = [];
  pointer.coarse = true;
  // jsdom lays nothing out and has no Range.getBoundingClientRect.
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
  cleanup();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = '';
  if (rangeRect)
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect);
  else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  if (elementRect)
    Object.defineProperty(
      Element.prototype,
      'getBoundingClientRect',
      elementRect,
    );
});

test('in a native app, Cite comes back once a dragged selection handle settles, with no touchend', async () => {
  const list = transcript();
  render(
    <CitationSelectionToolbar
      container={{ current: list }}
      sources={['answer', 'message', 'tool']}
      phoneOffers
      onCite={vi.fn()}
    />,
    { container: document.body.appendChild(document.createElement('div')) },
  );
  await longPressThenDragHandle();
  await waitFor(() => expect(native.available.at(-1)).toBe(true));
});

test('in a phone browser, a finger still on the screen keeps the pill away', async () => {
  native.has = false;
  const list = transcript();
  const view = render(
    <>
      <CitationPill />
      <CitationSelectionToolbar
        container={{ current: list }}
        sources={['answer', 'message', 'tool']}
        phoneOffers
        onCite={vi.fn()}
      />
    </>,
    { container: document.body.appendChild(document.createElement('div')) },
  );
  act(() => {
    document.dispatchEvent(new Event('touchstart'));
    select('It streams in small pieces'.length);
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(view.queryByRole('button', { name: 'Cite selection' })).toBeNull();
  act(() => {
    document.dispatchEvent(new Event('touchend'));
  });
  await waitFor(() =>
    expect(view.getByRole('button', { name: 'Cite selection' })).toBeTruthy(),
  );
});
