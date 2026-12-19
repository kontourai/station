/**
 * @vitest-environment jsdom
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { ToolCallDisplay } from '../components/chat/ToolCallDisplay';

afterEach(cleanup);

const row = () => document.querySelector('.tool-call__line');
const serverTag = () =>
  document.querySelector('.tool-call__server')?.textContent ?? null;
const label = () =>
  document.querySelector('.tool-call__label')?.textContent ?? null;

describe('ToolCallDisplay — another server’s tool', () => {
  test('names the server beside the action on Claude and Codex alike', () => {
    for (const toolName of [
      'mcp__claude_ai_Linear__list_issues',
      'Linear/list_issues',
    ]) {
      render(
        <ToolCallDisplay
          toolCall={{
            type: 'tool-invocation',
            toolCallId: toolName,
            toolName,
            args: { query: 'login bug' },
            state: 'completed',
            result: '[]',
          }}
        />,
      );
      expect(serverTag()).toBe('Linear');
      expect(label()).toBe('Listed issues · “login bug”');
      expect(row()?.textContent).not.toContain('mcp');
      cleanup();
    }
  });

  test('Station’s own tools and engine built-ins carry no server tag', () => {
    render(
      <ToolCallDisplay
        toolCall={{
          type: 'tool-invocation',
          toolCallId: 'a',
          toolName: 'TodoWrite',
          args: { todos: [{ status: 'completed' }] },
          state: 'completed',
          result: 'ok',
        }}
      />,
    );
    expect(serverTag()).toBeNull();
    expect(label()).toBe('Updated the plan · 1 of 1 done');
  });
});
