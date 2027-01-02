export interface ChangedPart {
  kind: 'same' | 'new' | 'old' | 'gap';
  text: string;
}

/** Above this many words on either side the middle is shown as replaced whole. */
const MAX_WORDS = 1_500;
/** Unchanged text kept on each side of a change. */
const AROUND = 60;

const words = (text: string) =>
  text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];

/**
 * What differs between two texts, word by word, with a little of what stayed
 * the same around it. `gap` stands for unchanged text that is left out.
 */
export function changedWords(before: string, after: string): ChangedPart[] {
  const a = words(before);
  const b = words(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start])
    start += 1;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end += 1;

  const parts: ChangedPart[] = [];
  const add = (kind: ChangedPart['kind'], text: string) => {
    const last = parts.at(-1);
    if (!text) return;
    if (last?.kind === kind) last.text += text;
    else parts.push({ kind, text });
  };
  add('same', a.slice(0, start).join(''));
  const from = a.slice(start, a.length - end);
  const to = b.slice(start, b.length - end);
  if (from.length > MAX_WORDS || to.length > MAX_WORDS) {
    add('old', from.join(''));
    add('new', to.join(''));
  } else for (const [kind, text] of commonWords(from, to)) add(kind, text);
  add('same', a.slice(a.length - end).join(''));
  return shorten(joinAcrossSpaces(parts));
}

/** The longest run of words both sides share, in order. */
function* commonWords(
  from: readonly string[],
  to: readonly string[],
): Generator<['same' | 'old' | 'new', string]> {
  const width = to.length + 1;
  const length = new Uint16Array((from.length + 1) * width);
  for (let i = from.length - 1; i >= 0; i -= 1)
    for (let j = to.length - 1; j >= 0; j -= 1)
      length[i * width + j] =
        from[i] === to[j]
          ? length[(i + 1) * width + j + 1]! + 1
          : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
  let i = 0;
  let j = 0;
  while (i < from.length && j < to.length)
    if (from[i] === to[j]) {
      yield ['same', from[i]!];
      i += 1;
      j += 1;
    } else if (length[(i + 1) * width + j]! >= length[i * width + j + 1]!) {
      yield ['old', from[i]!];
      i += 1;
    } else {
      yield ['new', to[j]!];
      j += 1;
    }
  for (; i < from.length; i += 1) yield ['old', from[i]!];
  for (; j < to.length; j += 1) yield ['new', to[j]!];
}

/** "red boat" to "blue ship" reads as one change, not as two around a space. */
function joinAcrossSpaces(parts: readonly ChangedPart[]): ChangedPart[] {
  const joined: ChangedPart[] = [];
  let old = '';
  let fresh = '';
  const flush = () => {
    if (old) joined.push({ kind: 'old', text: old });
    if (fresh) joined.push({ kind: 'new', text: fresh });
    old = '';
    fresh = '';
  };
  for (const [index, part] of parts.entries()) {
    if (part.kind === 'old') old += part.text;
    else if (part.kind === 'new') fresh += part.text;
    else if (!part.text.trim() && old && fresh && index < parts.length - 1) {
      old += part.text;
      fresh += part.text;
    } else {
      flush();
      joined.push(part);
    }
  }
  flush();
  return joined;
}

function shorten(parts: readonly ChangedPart[]): ChangedPart[] {
  return parts.flatMap((part, index) => {
    if (part.kind !== 'same' || part.text.length <= AROUND * 2) return [part];
    const head =
      index === 0 ? '' : cutAtWord(part.text.slice(0, AROUND), 'end');
    const tail =
      index === parts.length - 1
        ? ''
        : cutAtWord(part.text.slice(-AROUND), 'start');
    return [
      { kind: 'same' as const, text: head },
      { kind: 'gap' as const, text: '…' },
      { kind: 'same' as const, text: tail },
    ].filter(({ text }) => text);
  });
}

function cutAtWord(text: string, side: 'start' | 'end'): string {
  return side === 'end'
    ? text.replace(/\S+$/u, '') || text
    : text.replace(/^\S+/u, '') || text;
}
