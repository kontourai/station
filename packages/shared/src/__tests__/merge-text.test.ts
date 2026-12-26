import { describe, expect, test } from 'vitest';
import { carryOffset, mergeText } from '../merge-text.js';

const BASE = [
  '# Goal',
  'Times for the harbour mouth.',
  '',
  '# Done when',
  '- [ ] Monday has a time',
  '- [ ] Tuesday has a time',
].join('\n');

describe('mergeText', () => {
  test('changes in different places are both applied, from either side', () => {
    const mine = BASE.replace('harbour mouth', 'harbour mouth and the pier');
    const theirs = `${BASE.replace('[ ] Monday', '[x] Monday')}\n- [ ] Wednesday has a time`;
    const wanted = [
      '# Goal',
      'Times for the harbour mouth and the pier.',
      '',
      '# Done when',
      '- [x] Monday has a time',
      '- [ ] Tuesday has a time',
      '- [ ] Wednesday has a time',
    ].join('\n');
    expect(mergeText(BASE, mine, theirs)).toEqual({
      text: wanted,
      both: false,
    });
    expect(mergeText(BASE, theirs, mine)).toEqual({
      text: wanted,
      both: false,
    });
  });

  test('changes in the same line but different words are both applied', () => {
    expect(
      mergeText(
        'Boats leave at nine from the pier.',
        'Boats leave at ten from the pier.',
        'All boats leave at nine from the old pier.',
      ),
    ).toEqual({
      text: 'All boats leave at ten from the old pier.',
      both: false,
    });
  });

  test('the same words changed by both stay in both versions', () => {
    expect(
      mergeText(
        'Boats leave at nine.',
        'Boats leave at ten.',
        'Boats leave at noon.',
      ),
    ).toEqual({ text: 'Boats leave at noon ten.', both: true });
  });

  test('two rewritten phrases stand beside each other, never woven together', () => {
    expect(mergeText('server truth', 'pending gap draft', 'new truth')).toEqual(
      { text: 'new truth pending gap draft', both: true },
    );
  });

  test('both writing at the same place keeps both, theirs first', () => {
    expect(
      mergeText('List:\n', 'List:\n- mine\n', 'List:\n- theirs\n'),
    ).toEqual({ text: 'List:\n- theirs\n- mine\n', both: true });
  });

  test('deleting what the other has just changed keeps the change', () => {
    const base = 'Keep this. Boats leave at nine. And this.';
    const deleted = 'Keep this. And this.';
    const changed = 'Keep this. Boats leave at noon sharp. And this.';
    expect(mergeText(base, deleted, changed).text).toContain('noon sharp');
    expect(mergeText(base, changed, deleted).text).toContain('noon sharp');
  });

  test('deleting something else than the other changed deletes it', () => {
    expect(
      mergeText('one two three four', 'one three four', 'one two three five'),
    ).toEqual({ text: 'one three five', both: false });
  });

  test('the same change on both sides counts once', () => {
    expect(mergeText('a b c', 'a x c', 'a x c')).toEqual({
      text: 'a x c',
      both: false,
    });
    expect(mergeText('a b c d e', 'a x c d f', 'a x c d e')).toEqual({
      text: 'a x c d f',
      both: false,
    });
  });

  test('one side unchanged gives the other as it is', () => {
    expect(mergeText('a', 'a', 'b')).toEqual({ text: 'b', both: false });
    expect(mergeText('a', 'b', 'a')).toEqual({ text: 'b', both: false });
    expect(mergeText('', 'mine', '')).toEqual({ text: 'mine', both: false });
  });

  test('emoji, accents and Windows line ends stay whole', () => {
    const base = 'Fähre 🚢 um neun\r\nEnde\r\n';
    const merged = mergeText(
      base,
      base.replace('neun', 'zehn'),
      base.replace('🚢', '⛴️'),
    );
    expect(merged).toEqual({
      text: 'Fähre ⛴️ um zehn\r\nEnde\r\n',
      both: false,
    });
  });

  test('no word that either side wrote is ever missing', () => {
    // Small steps from a fixed seed, so a failure can be repeated.
    let seed = 20_261_224;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % below;
    };
    let named = 0;
    const edit = (text: string, who: string) => {
      const words = text.split(' ');
      const added: string[] = [];
      for (let step = 0; step < 1 + random(4); step += 1) {
        const at = random(words.length + 1);
        named += 1;
        const word = `${who}${named}`;
        if (random(3) === 0) words.splice(at, 1);
        else {
          words.splice(at, random(2), word);
          added.push(word);
        }
      }
      return { text: words.join(' '), added };
    };
    for (let round = 0; round < 500; round += 1) {
      const base = Array.from(
        { length: 3 + random(12) },
        (_, index) => `w${index}`,
      ).join(' ');
      const mine = edit(base, 'm');
      const theirs = edit(base, 't');
      const merged = mergeText(base, mine.text, theirs.text);
      const words = merged.text.split(/\s+/);
      for (const [side, other] of [
        [mine, theirs],
        [theirs, mine],
      ] as const)
        for (const word of side.added)
          if (side.text.split(' ').includes(word))
            expect(
              words,
              `${JSON.stringify({ base, mine: mine.text, theirs: theirs.text, merged: merged.text, other: other.text })}`,
            ).toContain(word);
    }
  });

  test('two long texts that differ everywhere are merged in reasonable time', () => {
    const long = (word: string) =>
      Array.from({ length: 2_500 }, (_, index) => `${word}${index}`).join(' ');
    const started = performance.now();
    const merged = mergeText(long('a'), long('b'), long('c'));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(merged.both).toBe(true);
    expect(merged.text).toContain('b2499');
    expect(merged.text).toContain('c2499');
  });
});

describe('carryOffset', () => {
  test('a caret stays behind the words it stood behind', () => {
    const before = 'one two three';
    const after = 'zero one two and three';
    expect(carryOffset(before, after, 0)).toBe('zero '.length);
    expect(carryOffset(before, after, 'one two'.length)).toBe(
      'zero one two'.length,
    );
    expect(carryOffset(before, after, before.length)).toBe(after.length);
  });

  test('a caret in a replaced word goes to the end of its replacement', () => {
    expect(carryOffset('at nine sharp', 'at noon sharp', 5)).toBe(7);
  });

  test('later changes do not move it', () => {
    expect(carryOffset('one two', 'one two three', 3)).toBe(3);
  });
});
