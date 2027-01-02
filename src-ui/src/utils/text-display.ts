export function countWords(content: string): number {
  const trimmed = content.trim();
  if (!trimmed) return 0;
  const Segmenter = (
    Intl as typeof Intl & {
      Segmenter?: new (
        locale?: string,
        options?: { granularity?: string },
      ) => { segment(input: string): Iterable<{ isWordLike?: boolean }> };
    }
  ).Segmenter;
  if (Segmenter) {
    let count = 0;
    for (const segment of new Segmenter(undefined, {
      granularity: 'word',
    }).segment(trimmed)) {
      if (segment.isWordLike) count += 1;
    }
    return count;
  }
  return trimmed.match(/\S+/gu)?.length ?? 0;
}

/**
 * Collapse whitespace and trim, stopping once the result exceeds `max`
 * UTF-16 units. Each label owns its cut point and ellipsis.
 */
export function compactTextPrefix(text: string, max: number): string {
  let compact = '';
  const whitespace = /\s+/y;
  for (let index = 0; index < text.length && compact.length <= max; ) {
    whitespace.lastIndex = index;
    if (whitespace.test(text)) {
      index = whitespace.lastIndex;
      if (index === text.length) break;
      if (compact) compact += ' ';
    }
    const character = String.fromCodePoint(text.codePointAt(index)!);
    compact += character;
    index += character.length;
  }
  return compact;
}
