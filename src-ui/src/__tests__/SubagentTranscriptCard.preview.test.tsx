/**
 * @vitest-environment jsdom
 *
 * #4266: the collapsed subagent card shows one plain line of the stored
 * summary. A summary that opens "Found three test issues in `e80310601`:"
 * and lists them below used to stop at the colon, with its code span's
 * backticks shown and, once cut, a stray backtick left behind.
 */

import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { SubagentTranscriptCard } from '../components/chat/SubagentTranscriptCard';
import { markdownPreviewLine } from '../utils/markdownPreviewLine';

afterEach(cleanup);

const SUMMARY = [
  'Found three test issues in `e80310601`:',
  '',
  '- `tool-call-groups.test.ts` pins the **old** count',
  '- [the fixture](https://example.test/f) is stale',
  '- `ToolCallBatch` misses a state',
].join('\n');

function card(summary: string, stationName?: string) {
  const item: ChildWorkItem = {
    producer: 'engine-subagent',
    reporterThreadId: 'thread-1',
    childId: 'child-1',
    status: 'completed',
    parent: { toolCallId: 'call-1', turnId: 'turn-1' },
    title: 'Review the tests',
    startedAt: '2026-10-28T00:00:00.000Z',
    endedAt: '2026-10-28T00:01:05.000Z',
    result: { summary },
  } as ChildWorkItem;
  const { container } = render(
    <SubagentTranscriptCard
      child={{ item, provider: 'claude', toolAnchor: true, stationName }}
    />,
  );
  return container.querySelector('.subagent-card__preview')?.textContent;
}

describe('subagent card preview', () => {
  test('a first line ending in ":" carries the first list item, with no Markdown syntax', () => {
    const preview = card(SUMMARY);
    expect(preview).toBe(
      'Found three test issues in e80310601: tool-call-groups.test.ts pins the old count',
    );
    expect(preview).not.toContain('`');
    expect(preview).not.toContain('*');
  });

  test('the Station stays visible as the reader expands the result', () => {
    card(SUMMARY, 'Workshop');
    const toggle = screen.getByRole('button', { expanded: false });
    expect(toggle.contains(screen.getByText('Workshop'))).toBe(true);
    fireEvent.click(toggle);
    expect(
      screen
        .getByRole('button', { expanded: true })
        .contains(screen.getByText('Workshop')),
    ).toBe(true);
  });

  test('a plain first line is shown as it reads', () => {
    expect(markdownPreviewLine('## Done\n\nAll **green**.')).toBe('Done');
    expect(markdownPreviewLine('```ts\nconst a = 1;\n```')).toBe(
      'const a = 1;',
    );
    expect(markdownPreviewLine('Checked `a` and `b`.')).toBe(
      'Checked a and b.',
    );
    expect(markdownPreviewLine('Notes:\n\nNo list follows.')).toBe('Notes:');
  });
});
