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

  test("the engine's own server name wins over one read from the tool name", () => {
    render(
      <ToolCallDisplay
        toolCall={{
          type: 'tool-invocation',
          toolCallId: 'fc',
          toolName: 'mcp__claude_ai_gdrive__search_files',
          toolServerTitle: 'Google Drive',
          args: { query: 'roadmap' },
          state: 'completed',
          result: '[]',
        }}
      />,
    );
    expect(serverTag()).toBe('Google Drive');
    // A search keeps the search wording; the tag names the server.
    expect(label()).toBe('Searched roadmap');
  });
});

describe('ToolCallDisplay — a path-shaped title', () => {
  test('a read titled like a directory path carries no server tag', () => {
    render(
      <ToolCallDisplay
        toolCall={{
          type: 'tool-invocation',
          toolCallId: 'ls',
          toolName: 'src/components',
          toolKind: 'read',
          args: { path: 'src/components' },
          state: 'completed',
          result: 'a.ts',
        }}
      />,
    );
    expect(serverTag()).toBeNull();
  });
});

describe('ToolCallDisplay — a described command', () => {
  test('shows the command after its description, one step quieter', () => {
    render(
      <ToolCallDisplay
        toolCall={{
          type: 'tool-invocation',
          toolCallId: 'sh',
          toolName: 'Bash',
          args: { command: 'uname -a', description: 'Show system information' },
          state: 'completed',
          result: 'Darwin',
        }}
      />,
    );
    expect(label()).toBe('Show system information · uname -a');
    expect(
      document.querySelector('.tool-call__label .tool-call__command')
        ?.textContent,
    ).toBe(' · uname -a');
  });
});
