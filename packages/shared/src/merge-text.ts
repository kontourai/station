/**
 * Two people, or a person and an agent, changed the same text at once. Each
 * change is applied to what the other one wrote. Where both changed the same
 * words, neither version may disappear without a word: both stay in the text,
 * and `both` says so.
 */
export interface MergedText {
  readonly text: string;
  /** Some words were changed by both, and both versions are in the text. */
  readonly both: boolean;
}

/** One change against a list of words: `[start, end)` replaced by `words`. */
interface Change {
  readonly start: number;
  readonly end: number;
  readonly words: readonly string[];
}

/**
 * Past this many differing words the texts have little in common, and looking
 * for more would only cost time: the rest counts as one change.
 */
const MAX_DIFFERENCE = 400;

/** Words, runs of space, and every other character for itself. */
function wordsOf(text: string): string[] {
  return text.match(/\r?\n|[^\S\r\n]+|[\p{L}\p{N}\p{M}_]+|[\s\S]/gu) ?? [];
}

/** The changes from `before` to `after`, in order (Myers' shortest edit). */
function changesBetween(
  before: readonly string[],
  after: readonly string[],
): Change[] {
  let head = 0;
  while (
    head < before.length &&
    head < after.length &&
    before[head] === after[head]
  )
    head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail += 1;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  if (!a.length && !b.length) return [];
  const whole = [{ start: head, end: head + a.length, words: b }];
  if (!a.length || !b.length) return whole;

  const most = Math.min(a.length + b.length, MAX_DIFFERENCE);
  const reach = new Map<number, number>([[1, 0]]);
  const trail: Map<number, number>[] = [];
  let found = false;
  for (let d = 0; d <= most && !found; d += 1) {
    trail.push(new Map(reach));
    for (let k = -d; k <= d; k += 2) {
      const down =
        k === -d ||
        (k !== d && (reach.get(k - 1) ?? -1) < (reach.get(k + 1) ?? -1));
      let x = down ? (reach.get(k + 1) ?? 0) : (reach.get(k - 1) ?? 0) + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      reach.set(k, x);
      if (x >= a.length && x - k >= b.length) {
        found = true;
        break;
      }
    }
  }
  if (!found) return whole;

  const kept: [number, number][] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trail.length - 1; d >= 0; d -= 1) {
    const last = trail[d]!;
    const k = x - y;
    const down =
      k === -d ||
      (k !== d && (last.get(k - 1) ?? -1) < (last.get(k + 1) ?? -1));
    const from = down ? k + 1 : k - 1;
    const fromX = d === 0 ? 0 : (last.get(from) ?? 0);
    const fromY = d === 0 ? 0 : fromX - from;
    while (x > fromX && y > fromY && a[x - 1] === b[y - 1]) {
      x -= 1;
      y -= 1;
      kept.push([x, y]);
    }
    x = fromX;
    y = fromY;
  }
  kept.reverse();
  const changes: Change[] = [];
  let ax = 0;
  let by = 0;
  for (const [nextA, nextB] of [...kept, [a.length, b.length] as const]) {
    if (nextA > ax || nextB > by)
      changes.push({
        start: head + ax,
        end: head + nextA,
        words: b.slice(by, nextB),
      });
    ax = nextA + 1;
    by = nextB + 1;
  }
  return asPhrases(before, changes);
}

/**
 * Changes with nothing but space between them are one: two rewritten phrases
 * that share only their spaces must not be woven into each other.
 */
function asPhrases(before: readonly string[], changes: Change[]): Change[] {
  const phrases: Change[] = [];
  for (const change of changes) {
    const last = phrases.at(-1);
    const between = last && before.slice(last.end, change.start);
    if (last && between!.every((word) => /^[^\S\r\n]+$/.test(word)))
      phrases[phrases.length - 1] = {
        start: last.start,
        end: change.end,
        words: [...last.words, ...between!, ...change.words],
      };
    else phrases.push(change);
  }
  return phrases;
}

/** Whether two changes touch the same words, or insert at the same place. */
function meet(a: Change, b: Change): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  return a.start < b.end && b.start < a.end;
}

/** `[start, end)` of `base` as one side left it. */
function sideOf(
  base: readonly string[],
  start: number,
  end: number,
  changes: readonly Change[],
): string {
  let out = '';
  let at = start;
  for (const change of changes) {
    out += base.slice(at, change.start).join('') + change.words.join('');
    at = change.end;
  }
  return out + base.slice(at, end).join('');
}

const wrote = (changes: readonly Change[]) =>
  changes
    .map(({ words }) => words.join(''))
    .filter((text) => text.trim())
    .join(' ');

/** Theirs first, then mine, never run together into one word. */
function beside(theirs: string, mine: string): string {
  if (!theirs || !mine || /\s$/.test(theirs) || /^\s/.test(mine))
    return theirs + mine;
  return `${theirs}${theirs.includes('\n') || mine.includes('\n') ? '\n' : ' '}${mine}`;
}

/** Applies what `mine` and `theirs` each changed in `base`. */
export function mergeText(
  base: string,
  mine: string,
  theirs: string,
): MergedText {
  if (mine === theirs || theirs === base) return { text: mine, both: false };
  if (mine === base) return { text: theirs, both: false };
  const words = wordsOf(base);
  const mineLeft = changesBetween(words, wordsOf(mine));
  const theirsLeft = changesBetween(words, wordsOf(theirs));
  let text = '';
  let both = false;
  let at = 0;
  while (mineLeft.length || theirsLeft.length) {
    const nextIsMine =
      !theirsLeft.length ||
      (!!mineLeft.length &&
        (mineLeft[0]!.start < theirsLeft[0]!.start ||
          (mineLeft[0]!.start === theirsLeft[0]!.start &&
            mineLeft[0]!.end <= theirsLeft[0]!.end)));
    const m: Change[] = [];
    const t: Change[] = [];
    (nextIsMine ? m : t).push((nextIsMine ? mineLeft : theirsLeft).shift()!);
    // Everything that touches the same stretch belongs together.
    for (let grown = true; grown; ) {
      grown = false;
      while (mineLeft.length && t.some((other) => meet(mineLeft[0]!, other))) {
        m.push(mineLeft.shift()!);
        grown = true;
      }
      while (
        theirsLeft.length &&
        m.some((other) => meet(theirsLeft[0]!, other))
      ) {
        t.push(theirsLeft.shift()!);
        grown = true;
      }
    }
    const all = [...m, ...t];
    const start = Math.min(...all.map((change) => change.start));
    const end = Math.max(...all.map((change) => change.end));
    text += words.slice(at, start).join('');
    at = end;
    const mineSide = sideOf(words, start, end, m);
    const theirsSide = sideOf(words, start, end, t);
    if (!t.length || mineSide === theirsSide) text += mineSide;
    else if (!m.length) text += theirsSide;
    else if (!wrote(m)) text += theirsSide;
    else if (!wrote(t)) text += mineSide;
    else {
      both = true;
      text += beside(theirsSide, m.map((c) => c.words.join('')).join(''));
    }
  }
  return { text: text + words.slice(at).join(''), both };
}

/** Where a caret at `offset` in `before` stands in `after`. */
export function carryOffset(
  before: string,
  after: string,
  offset: number,
): number {
  if (before === after) return offset;
  const words = wordsOf(before);
  let shift = 0;
  let start = 0;
  let index = 0;
  for (const change of changesBetween(words, wordsOf(after))) {
    for (; index < change.start; index += 1) start += words[index]!.length;
    if (start >= offset && !(change.start === 0 && offset === 0)) break;
    const removed = words.slice(change.start, change.end).join('').length;
    const added = change.words.join('').length;
    // Inside a replaced stretch the caret goes to its new end.
    if (offset < start + removed) return start + shift + added;
    shift += added - removed;
  }
  return Math.min(after.length, offset + shift);
}
