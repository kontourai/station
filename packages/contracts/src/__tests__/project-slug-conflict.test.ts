import { describe, expect, test } from 'vitest';
import {
  describeProjectSlugConflict,
  findProjectSlugConflict,
} from '../project.js';

describe('the taken-name refusal both halves share', () => {
  const conflict = findProjectSlugConflict('audit-alpha', [
    'audit-alpha',
    'audit-alpha-2',
  ]);

  test('names the project, never its slug, and the free slug rides in the conflict', () => {
    expect(conflict).toEqual({
      takenSlug: 'audit-alpha',
      suggestedSlug: 'audit-alpha-3',
    });
    const sentence = describeProjectSlugConflict('Audit Alpha', conflict!);
    expect(sentence).toBe("A project called 'Audit Alpha' already exists.");
    expect(sentence).not.toContain('audit-alpha');
  });

  test('a caller written against the earlier two-argument form still compiles and reads the same sentence', () => {
    // `typecheck:contracts` compiles this call: dropping the second parameter
    // makes it a TS2554 error for every published caller that passes it.
    expect(describeProjectSlugConflict('Audit Alpha', conflict!)).toBe(
      describeProjectSlugConflict('Audit Alpha'),
    );
  });
});
