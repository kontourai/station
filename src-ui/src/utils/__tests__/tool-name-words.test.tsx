/**
 * @vitest-environment jsdom
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import {
  toolNameWordsIfLoaded,
  useToolNameWordsReady,
} from '../tool-name-words';

describe('tool names in words for first-paint surfaces', () => {
  test('shows the humanized name until the phrases load, then re-renders with them', async () => {
    // Before the load: the name as the surface showed it before phrases.
    expect(
      toolNameWordsIfLoaded('mcp__github__create_issue', 'running'),
    ).toEqual({ text: 'mcp github create issue', phrase: false });
    // Not needed: nothing loads.
    const idle = renderHook(() => useToolNameWordsReady(false));
    await act(async () => {});
    expect(idle.result.current).toBe(false);
    const { result } = renderHook(() => useToolNameWordsReady(true));
    expect(result.current).toBe(false);
    // The hook starts the load and re-renders its caller when it lands.
    await waitFor(() => expect(result.current).toBe(true));
    await act(async () => {});
    expect(
      toolNameWordsIfLoaded('mcp__github__create_issue', 'running'),
    ).toEqual({ text: 'Creating issue', phrase: true });
    expect(toolNameWordsIfLoaded('TodoWrite', 'running').text).toBe(
      'Updating the plan',
    );
  });
});
