/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { ReasoningSection } from '../components/chat/ReasoningSection';
import { ToolCallBatch } from '../components/chat/ToolCallBatch';
import { ToolCallDisplay } from '../components/chat/ToolCallDisplay';
import {
  splitToolCallRuns,
  type ToolCallLike,
  type ToolCallRun,
} from '../components/chat/tool-call-runs';

afterEach(cleanup);

function runFor(parts: ToolCallLike[]): ToolCallRun {
  const [block] = splitToolCallRuns(parts);
  if (block?.type !== 'tool-call-run') throw new Error('expected a run');
  return block;
}

const renderCall = (part: ToolCallLike, index: number) => (
  <ToolCallDisplay key={index} toolCall={part as never} />
);

// As the transcript renders a folded reasoning step (`TranscriptParts`).
const renderInterlude = (part: ToolCallLike, index: number) => (
  <ReasoningSection
    key={index}
    content={typeof part.content === 'string' ? part.content : ''}
    fontSize={14}
    show
    hasAnswerText
    autoExpand={false}
  />
);

const reasoning = (content: string): ToolCallLike => ({
  type: 'reasoning',
  content,
});

const command = (id: string, state: string): ToolCallLike => ({
  type: 'tool-invocation',
  toolCallId: id,
  toolName: 'Bash',
  args: { command: `step ${id}` },
  state,
  ...(state === 'completed' ? { result: 'ok' } : {}),
});

const caption = () =>
  document.querySelector('.tool-call-batch__thought')?.textContent ?? null;
const summaryButton = () =>
  document.querySelector('button.tool-call-batch__summary') as HTMLElement;

describe('ToolCallBatch — the live thought caption', () => {
  const parts = [
    reasoning('**Reading the config**\n\nI should check the file.'),
    command('a', 'completed'),
    reasoning('Now I will run the tests. Then report.'),
    command('b', 'running'),
  ];

  test('a running batch shows its latest reasoning headline above its calls', () => {
    render(<ToolCallBatch run={runFor(parts)} renderCall={renderCall} />);
    expect(caption()).toBe('Now I will run the tests.');
  });

  test('opening the batch hides the caption: every step is shown in full', () => {
    render(
      <ToolCallBatch
        run={runFor(parts)}
        renderCall={renderCall}
        renderInterlude={renderInterlude}
      />,
    );
    fireEvent.click(summaryButton());
    expect(caption()).toBeNull();
    // Each step is its own expandable row, closed and headlined.
    expect(
      screen.getByRole('button', {
        name: /^Reasoning: Reading the config · \d+ words$/u,
      }),
    ).toBeTruthy();
  });

  test('a live turn keeps the caption between calls', () => {
    const between = [
      reasoning('Checking the output.'),
      command('a', 'completed'),
      command('b', 'completed'),
    ];
    render(
      <ToolCallBatch run={runFor(between)} renderCall={renderCall} live />,
    );
    expect(caption()).toBe('Checking the output.');
  });

  test('a settled batch folds the caption into its summary', () => {
    const settled = [
      reasoning('Checking the output.'),
      command('a', 'completed'),
      command('b', 'completed'),
    ];
    render(<ToolCallBatch run={runFor(settled)} renderCall={renderCall} />);
    expect(caption()).toBeNull();
  });
});
