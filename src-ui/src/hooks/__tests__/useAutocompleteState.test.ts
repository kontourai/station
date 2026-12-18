// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { mentionToken } from '../../components/chat/composer-mentions';
import { detectComposerTrigger } from '../../lib/composerTrigger';
import { commandQueryAt, useAutocompleteState } from '../useAutocompleteState';

describe('commandQueryAt', () => {
  test("agrees with the trigger detector's start-of-message slash case", () => {
    const drafts = [
      '/',
      '/comp',
      '/comp please',
      ' /comp',
      'please /comp',
      '/usr/bin',
      '//',
      '/a\tb',
      '(/comp',
      `/${'x'.repeat(300)}`,
      '',
    ];
    for (const draft of drafts)
      for (let cursor = 0; cursor <= draft.length + 1; cursor++) {
        const trigger = detectComposerTrigger(draft, cursor);
        const expected =
          trigger?.kind === 'slash' && trigger.atMessageStart
            ? trigger.query
            : null;
        expect(commandQueryAt(draft, cursor), `${draft} @${cursor}`).toBe(
          expected,
        );
      }
  });

  test('opens for the first word of the message, wherever the caret is in it', () => {
    expect(commandQueryAt('/comp')).toBe('comp');
    expect(commandQueryAt('/')).toBe('');
    expect(commandQueryAt('/comp please', 5)).toBe('comp');
    expect(commandQueryAt('/comp please', 3)).toBe('co');
  });

  test('stays closed once the caret leaves that word or for a later slash', () => {
    expect(commandQueryAt('/comp please')).toBeNull();
    expect(commandQueryAt('please /comp')).toBeNull();
    expect(commandQueryAt(' /comp')).toBeNull();
    expect(commandQueryAt('/usr/bin')).toBeNull();
    expect(commandQueryAt('plain text')).toBeNull();
  });

  test('reads the caret against the displayed draft, not encoded mention tokens', () => {
    const mention = mentionToken({
      label: 'a.ts',
      path: 'src/a.ts',
      workspace: '/repo',
      authority: 'station',
      type: 'file',
    });
    const value = `/rev ${mention} more`;
    // Displayed as `/rev @a.ts more`; the caret after `/rev`.
    expect(commandQueryAt(value, 4)).toBe('rev');
    expect(commandQueryAt(value, 10)).toBeNull();
  });
});

describe('useAutocompleteState', () => {
  test('follows the caret for commands and keeps the /model argument picker', () => {
    const { result } = renderHook(() => useAutocompleteState());
    act(() => result.current.updateFromInput('/co please', 3));
    expect(result.current.commandQuery).toBe('co');
    expect(result.current.modelQuery).toBeNull();

    act(() => result.current.updateFromInput('/co please'));
    expect(result.current.commandQuery).toBeNull();

    act(() => result.current.updateFromInput('/model son', 2));
    expect(result.current.modelQuery).toBe('son');
    expect(result.current.commandQuery).toBeNull();

    act(() => result.current.closeAll());
    expect(result.current.modelQuery).toBeNull();
  });
});
