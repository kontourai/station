import { type MutableRefObject, type RefObject, useMemo } from 'react';
import type { SlashCommand } from '../../hooks/useSlashCommands';
import {
  type AutocompleteKeyboardController,
  AutocompleteSelector,
  rankSearchResults,
  type SearchField,
} from '../AutocompleteSelector';

interface SlashCommandSelectorProps {
  query: string;
  commands: SlashCommand[];
  /** Marks the engine's own commands with its name. */
  engineName?: string;
  onSelect: (command: SlashCommand) => void;
  onClose: () => void;
  maxHeight?: string;
  anchorRef?: RefObject<HTMLElement | null>;
  listboxId?: string;
  keyboardController?: MutableRefObject<AutocompleteKeyboardController | null>;
  onActiveDescendantChange?: (id: string | undefined) => void;
}

function commandWord(command: string): string {
  return command.startsWith('/') ? command.slice(1) : command;
}

function commandSearchFields(command: SlashCommand): SearchField[] {
  return [
    { text: commandWord(command.cmd), kind: 'name' },
    ...(command.aliases ?? []).map((alias) => ({
      text: commandWord(alias),
      kind: 'alias' as const,
    })),
    { text: command.description, kind: 'description' },
  ];
}

/** The commands a query finds, best match first. */
function rankSlashCommands<T extends SlashCommand>(
  commands: readonly T[],
  query: string,
): T[] {
  const ranked = rankSearchResults(commands, query, commandSearchFields);
  // `/custom` lists every custom command as well as anything named like it.
  if (query.trim().toLowerCase() !== 'custom') return ranked;
  const found = new Set(ranked);
  return [
    ...ranked,
    ...commands.filter((command) => command.isCustom && !found.has(command)),
  ];
}

export function SlashCommandSelector({
  query,
  commands,
  engineName,
  onSelect,
  onClose,
  maxHeight,
  anchorRef,
  listboxId,
  keyboardController,
  onActiveDescendantChange,
}: SlashCommandSelectorProps) {
  const items = useMemo(
    () =>
      rankSlashCommands(commands, query).map((cmd) => ({
        id: cmd.cmd,
        title: `${cmd.cmd}${!cmd.hideAliases && cmd.aliases?.length ? ` (${cmd.aliases.join(', ')})` : ''}`,
        description: cmd.hideAliases
          ? cmd.aliases?.find(
              (alias) =>
                commandWord(alias) === commandWord(query.trim().toLowerCase()),
            )
            ? `${cmd.description} · was /${commandWord(query.trim().toLowerCase())}`
            : cmd.description
          : cmd.description,
        badge:
          cmd.source === 'acp'
            ? engineName || 'Engine'
            : cmd.source === 'custom'
              ? 'Custom'
              : cmd.source === 'skill'
                ? 'Skill'
                : cmd.source === 'mcp-prompt'
                  ? 'MCP'
                  : cmd.source === 'builtin'
                    ? 'Platform'
                    : undefined,
        metadata: cmd,
      })),
    [query, commands, engineName],
  );

  return (
    <AutocompleteSelector
      items={items}
      onSelect={(item) => onSelect(item.metadata)}
      onClose={onClose}
      emptyMessage="No commands found"
      maxHeight={maxHeight}
      anchorRef={anchorRef}
      listboxId={listboxId}
      keyboardController={keyboardController}
      onActiveDescendantChange={onActiveDescendantChange}
      resetKey={query}
    />
  );
}
