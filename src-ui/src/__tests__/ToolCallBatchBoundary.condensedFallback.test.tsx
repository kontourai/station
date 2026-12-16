/**
 * @vitest-environment jsdom
 *
 * A run stays ONE line whatever the batch chunk is doing. Before, a run whose
 * chunk was still loading or failed to import drew every call and reasoning
 * step as its own row (a Kiro or OpenCode turn then read as a long list of
 * "Ran …" and "Reasoning · N words" rows). Both renderers mount runs through
 * this boundary, so this is the one place that owns that shape.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ToolCallRun } from '../components/chat/tool-call-runs';

const run: ToolCallRun = {
  type: 'tool-call-run',
  key: 'tool-call-run:a',
  calls: [
    {
      index: 1,
      part: {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'shell',
        state: 'completed',
      },
    },
    {
      index: 3,
      part: {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'shell',
        state: 'completed',
      },
    },
    {
      index: 4,
      part: {
        type: 'tool-invocation',
        toolCallId: 'c',
        toolName: 'shell',
        state: 'approval-requested',
        needsApproval: true,
      },
    },
  ],
  interludes: [{ index: 2, part: { type: 'reasoning', content: 'thinking' } }],
};

const renderCall = (part: { toolCallId?: string }) => (
  <div className="tool-call" data-call={part.toolCallId} />
);
const renderInterlude = () => <div className="reasoning-row" />;

afterEach(() => {
  cleanup();
  vi.doUnmock('../components/chat/ToolCallBatch');
  vi.resetModules();
});

async function mountWithChunk(chunk: () => Promise<unknown>) {
  vi.resetModules();
  vi.doMock('../components/chat/ToolCallBatch', chunk);
  const { ToolCallBatchBoundary } = await import(
    '../components/chat/ToolCallBatchBoundary'
  );
  return render(
    <ToolCallBatchBoundary
      run={run}
      renderCall={renderCall}
      renderInterlude={renderInterlude}
    />,
  );
}

const standaloneCalls = (container: HTMLElement) =>
  [...container.querySelectorAll('.tool-call')].filter(
    (row) => !row.closest('.tool-call-batch__pending-grant'),
  );

describe('a tool-call run before or without its batch chunk', () => {
  test('a run whose chunk is still loading is one line, with a waiting grant kept visible', async () => {
    const { container } = await mountWithChunk(() => new Promise(() => {}));
    const summaries = container.querySelectorAll('.tool-call-batch__summary');
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.textContent).toContain(
      '3 tool calls · 1 reasoning step',
    );
    expect(standaloneCalls(container)).toHaveLength(0);
    expect(container.querySelectorAll('.reasoning-row')).toHaveLength(0);
    // The approval-pending call keeps its Allow/Deny on screen.
    expect(
      container.querySelector(
        '.tool-call-batch__pending-grant [data-call="c"]',
      ),
    ).not.toBeNull();
  });

  test('a run whose chunk failed to import stays one line; opening it shows the rows in order and retries', async () => {
    let attempts = 0;
    const { container } = await mountWithChunk(async () => {
      attempts += 1;
      throw new Error('Failed to fetch dynamically imported module');
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const summary = container.querySelector<HTMLElement>(
      '.tool-call-batch__summary',
    );
    expect(summary).not.toBeNull();
    expect(standaloneCalls(container)).toHaveLength(0);
    expect(container.querySelectorAll('.reasoning-row')).toHaveLength(0);

    const before = attempts;
    await act(async () => {
      fireEvent.click(summary!);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(attempts).toBeGreaterThan(before);
    const rows = [
      ...container.querySelectorAll('.tool-call, .reasoning-row'),
    ].map((row) => row.getAttribute('data-call') ?? 'reasoning');
    expect(rows).toEqual(['a', 'reasoning', 'b', 'c']);
  });
});
