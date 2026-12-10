import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { ToolCallDisplay } from '../components/chat/ToolCallDisplay';
/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { MessageContent } from '../components/chat/message-bubble/MessageContent';
import {
  __resetReasoningDisclosureIntents,
  ReasoningSection,
} from '../components/chat/ReasoningSection';
import { StreamingMessageView } from '../components/chat/StreamingMessage';
import { ToolCallBatch } from '../components/chat/ToolCallBatch';
import { classifyToolCallRun } from '../components/chat/tool-call-groups';
import {
  splitToolCallRuns,
  type ToolCallLike,
  type ToolCallRun,
} from '../components/chat/tool-call-runs';
import type { ChatContentPart } from '../contexts/active-chats-state';

function renderCall(part: ToolCallLike, index: number) {
  return (
    <div key={index} data-testid={`tool-call-detail-${index}`}>
      {part.toolName ?? part.name}
    </div>
  );
}

function runFor(parts: ToolCallLike[]): ToolCallRun {
  const [block] = splitToolCallRuns(parts);
  if (block?.type !== 'tool-call-run') {
    throw new Error('expected a tool-call run');
  }
  return block;
}

describe.each(['streaming', 'settled', 'folded'] as const)(
  'reasoning in %s activity',
  (phase) => {
    afterEach(__resetReasoningDisclosureIntents);
    const contentParts: ChatContentPart[] = [
      { type: 'reasoning', content: 'Compare the available sources' },
      {
        type: 'tool-invocation',
        toolCallId: 'source',
        toolName: 'Read',
        args: { file_path: 'source.ts' },
        state: 'completed',
        result: 'source contents',
      },
    ];

    function message(showReasoning: boolean) {
      if (phase === 'streaming')
        return (
          <StreamingMessageView
            sessionId="reasoning-activity"
            agentIcon={null}
            agentIconStyle={{}}
            fontSize={14}
            streamingText="The answer"
            hasContent
            contentParts={contentParts}
            contentRevision={1}
            showReasoning={showReasoning}
            renderToolCall={(part, index) => (
              <ToolCallDisplay key={index} toolCall={part} />
            )}
            renderReasoning={(content, index, hasAnswerText) => (
              <ReasoningSection
                key={index}
                content={content}
                fontSize={14}
                show
                hasAnswerText={hasAnswerText}
              />
            )}
          />
        );
      return (
        <MessageContent
          contentParts={[
            ...contentParts,
            { type: 'text', content: 'The answer' },
          ]}
          textContent=""
          chatFontSize={14}
          showReasoning={showReasoning}
          showToolDetails={false}
          isStreamingMessage={false}
          foldWork={phase === 'folded'}
        />
      );
    }

    test('one call and reasoning share a disclosure that keeps both records reachable', async () => {
      render(message(true));
      const summary = await screen.findByRole('button', {
        name: /Read source.ts · 1 reasoning step/,
      });
      expect(screen.getByText('The answer')).toBeTruthy();
      expect(screen.queryByText('Compare the available sources')).toBeNull();
      fireEvent.click(summary);
      expect(
        await screen.findByRole('heading', {
          name: 'Read source.ts · 1 reasoning step',
        }),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', { name: /Reasoning · 4 words/ }),
      );
      expect(screen.getByText('Compare the available sources')).toBeTruthy();
      expect(screen.getByText('Read source.ts')).toBeTruthy();
      const rows = screen.getByRole('dialog').textContent ?? '';
      expect(rows.indexOf('Compare the available sources')).toBeLessThan(
        rows.lastIndexOf('Read source.ts'),
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Close tool call details' }),
      );
    });

    test('hidden reasoning leaves a solo tool inline without exposing a step count', async () => {
      render(message(false));
      expect(await screen.findByText('Read source.ts')).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /reasoning|Reasoning/ }),
      ).toBeNull();
      expect(screen.queryByText('Compare the available sources')).toBeNull();
    });
  },
);

describe('ToolCallBatch', () => {
  test('a multi-call run renders as a button with an accessible name from the summary', () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'Read',
        args: { file_path: 'a.ts' },
        state: 'completed',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'Bash',
        args: { command: 'npm test' },
        state: 'completed',
      },
    ]);
    const summary = classifyToolCallRun(run).summary;

    render(<ToolCallBatch run={run} renderCall={renderCall} />);

    const button = screen.getByRole('button', { name: summary });
    expect(button).toBeTruthy();
    expect(button.tagName).toBe('BUTTON');
  });

  test('opening the summary button reveals every individual call', async () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'Read',
        args: { file_path: 'a.ts' },
        state: 'completed',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'Bash',
        args: { command: 'npm test' },
        state: 'completed',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'c',
        toolName: 'Bash',
        args: { command: 'npm build' },
        state: 'completed',
      },
    ]);
    const summary = classifyToolCallRun(run).summary;

    render(<ToolCallBatch run={run} renderCall={renderCall} />);

    expect(screen.queryByTestId('tool-call-detail-0')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: summary }));

    expect(await screen.findByTestId('tool-call-detail-0')).toBeTruthy();
    expect(screen.getByTestId('tool-call-detail-1')).toBeTruthy();
    expect(screen.getByTestId('tool-call-detail-2')).toBeTruthy();
  });

  test('the sheet close button is a real button with an accessible name', async () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'Read',
        args: { file_path: 'a.ts' },
        state: 'completed',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'Bash',
        args: { command: 'npm test' },
        state: 'completed',
      },
    ]);
    const summary = classifyToolCallRun(run).summary;

    render(<ToolCallBatch run={run} renderCall={renderCall} />);
    fireEvent.click(screen.getByRole('button', { name: summary }));
    await screen.findByTestId('tool-call-detail-0');

    const closeButton = screen.getByRole('button', {
      name: 'Close tool call details',
    });
    expect(closeButton).toBeTruthy();
    expect(closeButton.tagName).toBe('BUTTON');
  });

  test('a single-call run renders the plain call detail with no batch button', () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'solo',
        toolName: 'Read',
        args: { file_path: 'a.ts' },
      },
    ]);

    render(<ToolCallBatch run={run} renderCall={renderCall} />);

    expect(screen.getByTestId('tool-call-detail-0')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ToolCallBatch failure disclosure (station#2652 redesign)', () => {
  test('a collapsed batch containing a failed call says so without being opened', () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'Bash',
        args: { command: 'npm test' },
        result: 'ok',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'Bash',
        args: { command: 'npm run lint' },
        error: 'exit 1',
      },
    ]);

    render(<ToolCallBatch run={run} renderCall={renderCall} />);

    const flag = screen.getByText('1 failed');
    expect(flag.className).toContain('tool-call-batch__failed');
  });

  test('a batch with no failures renders no failure flag', () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'Bash',
        args: { command: 'npm test' },
        result: 'ok',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'Read',
        args: { file_path: 'a.ts' },
        result: 'ok',
      },
    ]);

    render(<ToolCallBatch run={run} renderCall={renderCall} />);

    expect(screen.queryByText(/failed/)).toBe(null);
  });

  // station#1569 (item 3): a call the session ended on is not a failure and
  // not a success, and the header's verb can only decline to claim
  // completion — it cannot say how many.
  test('a collapsed batch discloses how many calls never reported', () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'Bash',
        args: { command: 'npm test' },
        result: 'ok',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'Bash',
        args: { command: 'npm run build' },
        state: 'unresolved',
      },
    ]);

    render(<ToolCallBatch run={run} renderCall={renderCall} />);

    const flag = screen.getByText('1 with no result');
    expect(flag.className).toContain('tool-call-batch__unresolved');
    // Never as a failure: nothing observed the tool fail.
    expect(screen.queryByText(/failed/)).toBe(null);
    // And the summary itself refuses the past tense.
    expect(screen.getByRole('button').textContent).toContain('2 commands');
    expect(screen.getByRole('button').textContent).not.toContain('Ran');
  });

  test('a batch with nothing unresolved renders no such flag', () => {
    const run = runFor([
      {
        type: 'tool-invocation',
        toolCallId: 'a',
        toolName: 'Bash',
        args: { command: 'npm test' },
        result: 'ok',
      },
      {
        type: 'tool-invocation',
        toolCallId: 'b',
        toolName: 'Bash',
        args: { command: 'npm run build' },
        result: 'ok',
      },
    ]);

    render(<ToolCallBatch run={run} renderCall={renderCall} />);

    expect(screen.queryByText(/with no result/)).toBe(null);
    expect(screen.getByRole('button').textContent).toContain('Ran 2 commands');
  });
});

test('explicit batch disclosure shows tool rows when inline details are hidden', async () => {
  render(
    <MessageContent
      contentParts={Array.from({ length: 4 }, (_, index) => ({
        type: 'tool-invocation' as const,
        toolCallId: `read-${index}`,
        toolName: 'Read',
        args: { file_path: `source-${index}.ts` },
        state: 'result' as const,
        result: 'file contents',
      }))}
      textContent=""
      chatFontSize={14}
      showReasoning={false}
      showToolDetails={false}
      isStreamingMessage={false}
    />,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: /Read 4 files|Used 4 tools/ }),
  );
  expect(await screen.findByText('Read source-0.ts')).toBeTruthy();
  expect(screen.getByText('Read source-3.ts')).toBeTruthy();
});

test('two consecutive tool calls collapse to the batch summary, not two rows', async () => {
  render(
    <MessageContent
      contentParts={[
        {
          type: 'tool-invocation',
          toolCallId: 'read-0',
          toolName: 'Read',
          args: { file_path: 'source-0.ts' },
          state: 'result',
          result: 'file contents',
        },
        {
          type: 'tool-invocation',
          toolCallId: 'read-1',
          toolName: 'Read',
          args: { file_path: 'source-1.ts' },
          state: 'result',
          result: 'file contents',
        },
      ]}
      textContent=""
      chatFontSize={14}
      showReasoning={false}
      showToolDetails={false}
      isStreamingMessage={false}
    />,
  );
  expect(
    await screen.findByRole('button', { name: /Read 2 files|Used 2 tools/ }),
  ).toBeTruthy();
  expect(screen.queryByText('Read source-0.ts')).toBeNull();
});

test('a UI milestone remains the same mounted node while an adjacent batch toggles', async () => {
  render(
    <MessageContent
      contentParts={[
        {
          type: 'tool-invocation',
          toolCallId: 'a',
          toolName: 'Read',
          state: 'result',
        },
        {
          type: 'tool-invocation',
          toolCallId: 'b',
          toolName: 'Read',
          state: 'result',
        },
        {
          type: 'ui-block',
          uiBlock: { type: 'card', body: 'Milestone reached', fields: [] },
        },
      ]}
      textContent=""
      chatFontSize={14}
      showReasoning={false}
      showToolDetails={false}
      isStreamingMessage={false}
    />,
  );
  const milestone = screen.getByText('Milestone reached');
  const toggle = await screen.findByRole('button', {
    name: /Used 2 tools|Read 2/,
  });
  fireEvent.click(toggle);
  expect(screen.getByText('Milestone reached')).toBe(milestone);
  fireEvent.click(toggle);
  expect(screen.getByText('Milestone reached')).toBe(milestone);
});

test('a collapsed run still surfaces Allow once under the summary', async () => {
  const onToolApproval = vi.fn();
  render(
    <MessageContent
      contentParts={[
        {
          type: 'tool-invocation',
          toolCallId: 'read-0',
          toolName: 'Read',
          args: { file_path: 'a.ts' },
          state: 'result',
          result: 'ok',
        },
        {
          type: 'tool-invocation',
          toolCallId: 'write-1',
          toolName: 'Write',
          args: { path: 'secrets.env' },
          needsApproval: true,
          state: 'awaiting-approval',
          approvalId: 'a1',
          allowedDecisions: approvalDecisions(),
        },
      ]}
      textContent=""
      chatFontSize={14}
      showReasoning={false}
      showToolDetails={false}
      isStreamingMessage={true}
      onToolApproval={onToolApproval}
    />,
  );
  expect(
    await screen.findByRole('button', { name: /1 file read, 1 file edit/ }),
  ).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(1);
  fireEvent.click(
    screen.getByRole('button', { name: /1 file read, 1 file edit/ }),
  );
  expect(await screen.findByText('Edit secrets.env')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  expect(onToolApproval).toHaveBeenCalled();
});

test('a solo tool call stays an inline row with no batch button', () => {
  render(
    <MessageContent
      contentParts={[
        {
          type: 'tool-invocation',
          toolCallId: 'read-0',
          toolName: 'Read',
          args: { file_path: 'source-0.ts' },
          state: 'result',
          result: 'file contents',
        },
      ]}
      textContent=""
      chatFontSize={14}
      showReasoning={false}
      showToolDetails={true}
      isStreamingMessage={false}
    />,
  );
  expect(screen.getByText('Read source-0.ts')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: /Read 1 file|Used 1 tool/ }),
  ).toBeNull();
});

test('a collapsed batch discloses an awaiting-approval call without being opened', () => {
  const run = runFor([
    {
      type: 'tool-invocation',
      toolCallId: 'a',
      toolName: 'Read',
      args: { file_path: 'a.ts' },
      state: 'result',
      result: 'ok',
    },
    {
      type: 'tool-invocation',
      toolCallId: 'b',
      toolName: 'Write',
      args: { path: 'secrets.env' },
      needsApproval: true,
      state: 'awaiting-approval',
    },
  ]);

  render(<ToolCallBatch run={run} renderCall={renderCall} />);

  const button = screen.getByRole('button', {
    name: /1 file read, 1 file edit/,
  });
  expect(button.textContent).not.toMatch(/edited/i);
  const flag = screen.getByText('Needs approval');
  expect(flag.className).toContain('tool-call-batch__awaiting');
});

// #3312: the plural flag counts in the ladder's word, "N need approval",
// never the retired "N awaiting approval".
test('a collapsed batch counts several awaiting-approval calls as needing approval', () => {
  const run = runFor(
    ['b', 'c'].map((id) => ({
      type: 'tool-invocation' as const,
      toolCallId: id,
      toolName: 'Write',
      args: { path: `${id}.env` },
      needsApproval: true,
      state: 'awaiting-approval' as const,
    })),
  );

  render(<ToolCallBatch run={run} renderCall={renderCall} />);

  const flag = screen.getByText('2 need approval');
  expect(flag.className).toContain('tool-call-batch__awaiting');
  expect(document.body.textContent).not.toMatch(/awaiting approval/i);
});

test('a policy-denied write is disclosed as denied, not as a generic failure', () => {
  const run = runFor([
    {
      type: 'tool-invocation',
      toolCallId: 'a',
      toolName: 'Read',
      args: { file_path: 'a.ts' },
      state: 'result',
      result: 'ok',
    },
    {
      type: 'tool-invocation',
      toolCallId: 'b',
      toolName: 'Write',
      args: { path: 'secrets.env' },
      state: 'error',
      error: 'blocked',
      approvalStatus: 'policy-denied',
    },
  ]);

  render(<ToolCallBatch run={run} renderCall={renderCall} />);

  expect(screen.getByText('1 denied')).toBeTruthy();
  expect(screen.queryByText('1 failed')).toBeNull();
});

test('a collapsed batch discloses a user-denied call without being opened', () => {
  const run = runFor([
    {
      type: 'tool-invocation',
      toolCallId: 'a',
      toolName: 'Read',
      args: { file_path: 'a.ts' },
      state: 'result',
      result: 'ok',
    },
    {
      type: 'tool-invocation',
      toolCallId: 'b',
      toolName: 'Write',
      args: { path: 'secrets.env' },
      needsApproval: false,
      cancelled: true,
      approvalStatus: 'user-denied',
    },
  ]);

  render(<ToolCallBatch run={run} renderCall={renderCall} />);

  expect(screen.getByText('1 denied')).toBeTruthy();
  expect(screen.getByRole('button').textContent).not.toMatch(/edited/i);
});

test('a collapsed batch discloses a cancelled call without being opened', () => {
  const run = runFor([
    {
      type: 'tool-invocation',
      toolCallId: 'a',
      toolName: 'Read',
      args: { file_path: 'a.ts' },
      state: 'result',
      result: 'ok',
    },
    {
      type: 'tool-invocation',
      toolCallId: 'b',
      toolName: 'Write',
      args: { path: 'secrets.env' },
      state: 'cancelled',
      cancelled: true,
    },
  ]);

  render(<ToolCallBatch run={run} renderCall={renderCall} />);

  expect(screen.getByText('1 cancelled')).toBeTruthy();
  expect(screen.getByRole('button').textContent).not.toMatch(/edited/i);
});

test('a live batch button keeps the inventory and progress count; the sheet titles the inventory', async () => {
  const run = runFor([
    {
      type: 'tool-invocation',
      toolCallId: 'a',
      toolName: 'Read',
      args: { file_path: 'a.ts' },
      state: 'completed',
    },
    {
      type: 'tool-invocation',
      toolCallId: 'b',
      toolName: 'Bash',
      args: { command: 'npm test' },
      state: 'running',
    },
  ]);
  const group = classifyToolCallRun(run);

  render(<ToolCallBatch run={run} renderCall={renderCall} />);

  fireEvent.click(
    screen.getByRole('button', {
      name: (name) => name.startsWith(group.summary),
    }),
  );
  expect(await screen.findByTestId('tool-call-detail-0')).toBeTruthy();
  expect(
    screen.getByRole('heading', { name: group.aggregateSummary }),
  ).toBeTruthy();
  expect(group.summary).toBe('1 file read, 1 command · 1 done · 1 running');
  expect(group.aggregateSummary).toBe('1 file read, 1 command');
});

test('a collapsed in-progress streaming batch shows the call progress on its live child row, not a second indicator', async () => {
  render(
    <StreamingMessageView
      sessionId="s1"
      agentIcon={null}
      agentIconStyle={{}}
      fontSize={14}
      streamingText=""
      hasContent
      contentParts={[
        {
          type: 'tool-invocation',
          toolCallId: 'a',
          toolName: 'Read',
          args: { file_path: 'a.ts' },
          state: 'completed',
        },
        {
          type: 'tool-invocation',
          toolCallId: 'b',
          toolName: 'Bash',
          args: { command: 'npm test' },
          state: 'running',
          progressMessage: 'still going',
        },
      ]}
      contentRevision={1}
      renderToolCall={(part, index) => (
        <div key={index}>{String(part.toolName ?? part.name)}</div>
      )}
    />,
  );
  expect(
    await screen.findByRole('button', { name: /1 file read, 1 command/ }),
  ).toBeTruthy();
  const progress = screen.getAllByText('still going');
  expect(progress).toHaveLength(1);
  expect(progress[0].className).toContain('tool-call-batch__child-progress');
  expect(
    progress[0]
      .closest('.tool-call-batch__child')
      ?.getAttribute('data-tool-call-id'),
  ).toBe('b');
  expect(document.querySelector('.streaming-progress')).toBeNull();
});

test('a running call beside an awaiting grant keeps a single progress line on the indicator', async () => {
  render(
    <StreamingMessageView
      sessionId="s1"
      agentIcon={null}
      agentIconStyle={{}}
      fontSize={14}
      streamingText=""
      hasContent
      contentParts={[
        {
          type: 'tool-invocation',
          toolCallId: 'a',
          toolName: 'Bash',
          args: { command: 'npm test' },
          state: 'running',
          progressMessage: 'still going',
        },
        {
          type: 'tool-invocation',
          toolCallId: 'b',
          toolName: 'Write',
          args: { path: 'secrets.env' },
          needsApproval: true,
          state: 'awaiting-approval',
        },
      ]}
      contentRevision={1}
      renderToolCall={(part, index) => (
        <ToolCallDisplay key={index} toolCall={part} showDetails={false} />
      )}
    />,
  );
  expect(await screen.findByText('still going')).toBeTruthy();
  expect(screen.getAllByText('still going')).toHaveLength(1);
  expect(document.querySelector('.streaming-activity')).toBeNull();
  expect(document.querySelector('.tool-call__progress')).toBeTruthy();
  expect(document.querySelector('.tool-call-batch__progress')).toBeNull();
});
