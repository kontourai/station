import { describe, expect, test } from 'vitest';
import { joinNames } from '../joinNames';

describe('joinNames', () => {
  test.each([
    [[], ''],
    [['Codex'], 'Codex'],
    [['Claude Code', 'Codex'], 'Claude Code and Codex'],
    [['Claude Code', 'Codex', 'Muse Code'], 'Claude Code, Codex and Muse Code'],
    [['A', 'B', 'C', 'D'], 'A, B, C and D'],
  ])('%j reads %j', (names, sentence) => {
    expect(joinNames(names)).toBe(sentence);
  });
});
