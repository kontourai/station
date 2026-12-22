import {
  type CitationSource,
  MAX_CITATION_TEXT_CHARS,
  type TextQuoteSelector,
} from '../../utils/citation-model';
import { createTextQuoteSelector, findTextQuote } from '../../utils/citations';

/**
 * The DOM side of citations. A citable region is marked with
 * `data-citation-source` (`answer`, `message` or `tool`) and names its
 * message with `data-citation-message`, `data-citation-session` and, where
 * known, `data-citation-turn` / `data-citation-tool-call`.
 *
 * Its text is read the way a person sees it: controls, hidden and
 * decorative elements are skipped, and a nested citable region (a tool's
 * output inside an answer) belongs to itself, not to its parent.
 */
const CITATION_SOURCE_SELECTOR = '[data-citation-source]';

const SKIPPED =
  'button,input,textarea,select,svg,[contenteditable=""],[contenteditable="true"],[hidden],[aria-hidden="true"],[data-citation-skip]';
const BLOCK =
  /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|THEAD|TFOOT|TR|UL)$/u;

const CELL = /^(TD|TH)$/u;

interface TextChunk {
  node: Text;
  start: number;
}

export interface CitableText {
  text: string;
  chunks: TextChunk[];
}

/** A region's visible text, with each text node's offset in it. */
function readCitableText(root: Element): CitableText {
  let text = '';
  const chunks: TextChunk[] = [];
  const breakLine = () => {
    if (text && !text.endsWith('\n')) text += '\n';
  };
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = (node as Text).data;
      if (!value) return;
      chunks.push({ node: node as Text, start: text.length });
      text += value;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (
      element !== root &&
      (element.matches(SKIPPED) || element.matches(CITATION_SOURCE_SELECTOR))
    )
      return;
    if (element.tagName === 'BR') {
      text += '\n';
      return;
    }
    const block = BLOCK.test(element.tagName);
    if (block) breakLine();
    // Cells of a row sit side by side; keep their words apart.
    else if (CELL.test(element.tagName) && text && !/\s$/u.test(text))
      text += ' ';
    for (const child of element.childNodes) visit(child);
    if (block) breakLine();
  };
  visit(root);
  return { text, chunks };
}

export interface CitableRegion {
  element: HTMLElement;
  source: CitationSource;
  sessionId: string;
  messageId: string;
  turnId?: string;
  toolCallId?: string;
}

function regionOf(node: Node | null): HTMLElement | null {
  const element =
    node?.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node?.parentElement;
  return element?.closest<HTMLElement>(CITATION_SOURCE_SELECTOR) ?? null;
}

function describeCitableRegion(element: HTMLElement): CitableRegion | null {
  const source = element.dataset.citationSource;
  if (source !== 'answer' && source !== 'message' && source !== 'tool')
    return null;
  // A tool's output names only its call; its message is the enclosing scope.
  const scope = element.closest<HTMLElement>('[data-citation-scope]');
  const messageId =
    element.dataset.citationMessage ?? scope?.dataset.citationScope;
  const sessionId =
    element.dataset.citationSession ?? scope?.dataset.citationScopeSession;
  const turnId =
    element.dataset.citationTurn ?? scope?.dataset.citationScopeTurn;
  const toolCallId = element.dataset.citationToolCall;
  if (!messageId || !sessionId || (source === 'tool' && !toolCallId))
    return null;
  return {
    element,
    source,
    sessionId,
    messageId,
    ...(turnId ? { turnId } : {}),
    ...(toolCallId ? { toolCallId } : {}),
  };
}

export type CitableSelection =
  | {
      ok: true;
      region: CitableRegion;
      selector: TextQuoteSelector;
      range: Range;
    }
  | { ok: false; reason: 'none' | 'outside' | 'across' | 'too-long' };

/**
 * The selection as a citation candidate. Only the text nodes the selection
 * actually covers count, so a triple-click that runs into the next block or
 * a selection that brushes a copy button still cites what was highlighted.
 * A selection spanning two messages is refused.
 */
export function captureCitableSelection(
  selection: Selection | null,
  within: Element | null,
): CitableSelection {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1)
    return { ok: false, reason: 'none' };
  const range = selection.getRangeAt(0);
  const start = regionOf(range.startContainer);
  const end = regionOf(range.endContainer);
  // A triple-click can end at the start of the next block, outside any region.
  const element = start ?? end;
  if (!element || (within && !within.contains(element)))
    return { ok: false, reason: 'outside' };
  if (
    start &&
    end &&
    start !== end &&
    !start.contains(end) &&
    !end.contains(start)
  )
    return { ok: false, reason: 'across' };
  const outer =
    start && end && start.contains(end)
      ? start
      : end && start && end.contains(start)
        ? end
        : element;
  const region = describeCitableRegion(outer);
  if (!region) return { ok: false, reason: 'outside' };
  const { text, chunks } = readCitableText(outer);
  let from = -1;
  let to = -1;
  for (const chunk of chunks) {
    if (!range.intersectsNode(chunk.node)) continue;
    const length = chunk.node.data.length;
    const localStart =
      chunk.node === range.startContainer ? range.startOffset : 0;
    const localEnd =
      chunk.node === range.endContainer ? range.endOffset : length;
    if (localEnd <= localStart) continue;
    if (from < 0) from = chunk.start + localStart;
    to = chunk.start + localEnd;
  }
  if (from < 0) return { ok: false, reason: 'none' };
  const selector = createTextQuoteSelector(text, from, to);
  if (!selector) return { ok: false, reason: 'none' };
  if (selector.text.length > MAX_CITATION_TEXT_CHARS)
    return { ok: false, reason: 'too-long' };
  return { ok: true, region, selector, range };
}

/** The live DOM range a citation's text occupies in `root` now, or null. */
export function resolveCitationRange(
  root: Element,
  selector: TextQuoteSelector,
): Range | null {
  const { text, chunks } = readCitableText(root);
  const match = findTextQuote(text, selector);
  if (!match) return null;
  const locate = (offset: number, preferEnd: boolean) => {
    for (const chunk of chunks) {
      const length = chunk.node.data.length;
      if (offset < chunk.start) continue;
      if (
        offset < chunk.start + length ||
        (preferEnd && offset === chunk.start + length)
      )
        return { node: chunk.node, offset: offset - chunk.start };
    }
    return null;
  };
  const from = locate(match.start, false);
  const to = locate(match.end, true);
  if (!from || !to) return null;
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
}
