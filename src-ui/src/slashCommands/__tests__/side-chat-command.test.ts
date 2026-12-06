import { describe, expect, test, vi } from 'vitest';
import { isSideChatLine, runSideChatLine } from '../side-chat-command';

describe('reading a /side line', () => {
  test('/side alone, with text, in any case, is a /side line; a longer command is not', () => {
    for (const line of ['/side', ' /SIDE  ', '/side why?', '/side /new x'])
      expect(isSideChatLine(line)).toBe(true);
    for (const line of ['/sidebar', '/sides x', 'side', '/new', 'a /side'])
      expect(isSideChatLine(line)).toBe(false);
  });

  test('/side alone starts it; text, or no way to make one here, refuses and starts nothing', () => {
    const start = vi.fn<() => string | undefined>();
    expect(runSideChatLine('/side', { start })).toEqual({ kind: 'started' });
    expect(start).toHaveBeenCalledTimes(1);

    start.mockClear();
    expect(runSideChatLine('/side why?', { start })).toEqual({
      kind: 'refused',
      reason: 'Send /side alone, then ask in the side chat',
    });
    expect(
      runSideChatLine('/side', { unavailable: 'Already a side chat', start }),
    ).toEqual({ kind: 'refused', reason: 'Already a side chat' });
    expect(start).not.toHaveBeenCalled();

    expect(runSideChatLine('/side', { start: () => 'Switched' })).toEqual({
      kind: 'refused',
      reason: 'Switched',
    });
  });

  test('with the preview off (no host) no line is /side', () => {
    expect(runSideChatLine('/side', undefined)).toEqual({ kind: 'not-side' });
    expect(runSideChatLine('/side why?', undefined)).toEqual({
      kind: 'not-side',
    });
  });
});
