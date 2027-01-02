// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SlashCommandSelector } from '../components/chat/SlashCommandSelector';
import type { SlashCommand } from '../hooks/useSlashCommands';

afterEach(cleanup);

const commands: SlashCommand[] = [
  { cmd: '/help', description: 'List available commands in the transcript' },
  { cmd: '/compact', description: 'Retain a bounded context summary' },
  {
    cmd: '/commands',
    aliases: ['/prompts'],
    description: 'List the commands available in this chat',
  },
  { cmd: '/code-review', description: 'Review a change', source: 'skill' },
  {
    cmd: '/deploy',
    description: 'Ship the build',
    isCustom: true,
    source: 'acp',
  },
];

function shownCommands(query: string) {
  render(
    <SlashCommandSelector
      query={query}
      commands={commands}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  // A row reads `/cmd (aliases)Description`; name it by the command it starts with.
  const shown = screen.queryAllByRole('option').map((option) => {
    const text = option.textContent ?? '';
    return commands.find(
      ({ cmd }) =>
        text.startsWith(cmd) && !/[a-z-]/.test(text.charAt(cmd.length)),
    )?.cmd;
  });
  cleanup();
  return shown;
}

describe('slash command ranking', () => {
  test('keeps the catalog order before anything is typed', () => {
    expect(shownCommands('')).toEqual([
      '/help',
      '/compact',
      '/commands',
      '/code-review',
      '/deploy',
    ]);
  });

  test('puts name matches first and description matches after them', () => {
    // `commands` starts the name; `/help` only says "commands".
    expect(shownCommands('comm')).toEqual(['/commands', '/help']);
    // Name prefixes, shortest first, then a description word.
    expect(shownCommands('co')).toEqual([
      '/compact',
      '/commands',
      '/code-review',
      '/help',
    ]);
    // A word inside a name.
    expect(shownCommands('review')).toEqual(['/code-review']);
  });

  test('finds a command by its alias, by scattered letters or by a word in its description', () => {
    expect(shownCommands('prompts')).toEqual(['/commands']);
    expect(shownCommands('cpt')).toEqual(['/compact']);
    expect(shownCommands('ship')).toEqual(['/deploy']);
  });

  test('`custom` still lists every custom command', () => {
    expect(shownCommands('custom')).toEqual(['/deploy']);
  });
});

test('marks the engine’s own commands with the engine’s name', () => {
  const menu = (engineName?: string) => (
    <SlashCommandSelector
      query="deploy"
      commands={commands}
      engineName={engineName}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />
  );
  const { rerender } = render(menu('Goose'));
  expect(screen.getByRole('option').textContent).toContain('Goose');
  rerender(menu());
  expect(screen.getByRole('option').textContent).toContain('Engine');
});
