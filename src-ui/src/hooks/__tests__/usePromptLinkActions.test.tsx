/**
 * @vitest-environment jsdom
 */

import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { readPromptLink } from '../../lib/promptLink';

const flags = vi.hoisted(() => ({ current: new Set<string>() }));
const copied = vi.hoisted(() => [] as string[]);

vi.mock('../useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags.current,
}));
const origin = vi.hoisted(() => ({
  current: { verified: true, origin: 'http://station.test' } as
    | { verified: true; origin: string }
    | { verified: false; explanation: string },
}));
vi.mock('../../utils/shareUiOrigin', () => ({
  deriveShareUiOrigin: () => origin.current,
}));
vi.mock('../useCopyToClipboardToast', () => ({
  useCopyToClipboardToast: () => async (text: string) => {
    copied.push(text);
    return true;
  },
}));

import { usePromptLinkActions } from '../usePromptLinkActions';

const trigger = document.createElement('button');

beforeEach(() => {
  flags.current = new Set(['prompt-links']);
  origin.current = { verified: true, origin: 'http://station.test' };
  copied.length = 0;
});

describe('Copy link to this draft', () => {
  test('is not offered while the preview is off', () => {
    flags.current = new Set();
    const { result } = renderHook(() =>
      usePromptLinkActions({ prompt: 'hello', context: '__global__' }),
    );
    expect(result.current).toEqual([]);
  });

  test('copies a link on this address that reads back as this draft', () => {
    const { result } = renderHook(() =>
      usePromptLinkActions({ prompt: 'Fix the build', context: 'api' }),
    );
    const [action] = result.current;
    expect(action).toMatchObject({
      label: 'Copy link to this draft',
      disabled: false,
    });
    action!.onSelect(trigger);
    expect(copied).toHaveLength(1);
    const url = new URL(copied[0]!);
    expect(url.origin).toBe('http://station.test');
    // The draft is in the fragment only: a server never receives it.
    expect(url.search).toBe('');
    expect(readPromptLink(url.hash)).toEqual({
      kind: 'draft',
      draft: { prompt: 'Fix the build', cleaned: false, projectSlug: 'api' },
    });
  });

  test('a draft with no project links to no project', () => {
    const { result } = renderHook(() =>
      usePromptLinkActions({ prompt: 'hello', context: '__global__' }),
    );
    result.current[0]!.onSelect(trigger);
    expect(new URL(copied[0]!).hash).toBe('#prompt=hello');
  });

  test('is unavailable in an app window, whose address nobody else can open', () => {
    origin.current = { verified: false, explanation: 'not a web address' };
    const { result } = renderHook(() =>
      usePromptLinkActions({ prompt: 'hello', context: 'api' }),
    );
    expect(result.current[0]).toMatchObject({
      disabled: true,
      disabledReason: 'Open Station in a browser to copy a link',
    });
    result.current[0]!.onSelect(trigger);
    expect(copied).toEqual([]);
  });

  test('is unavailable, with the reason, until the draft has text', () => {
    const { result } = renderHook(() =>
      usePromptLinkActions({ prompt: '  ', context: '__global__' }),
    );
    expect(result.current[0]).toMatchObject({
      disabled: true,
      disabledReason: 'Write the request first',
    });
    result.current[0]!.onSelect(trigger);
    expect(copied).toEqual([]);
  });
});
