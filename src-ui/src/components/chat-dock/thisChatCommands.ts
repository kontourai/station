import { useLayoutEffect } from 'react';
import type { OverflowAction } from '../ActionOverflowMenu';

export type ChatCommandIdentity = {
  key: string;
  isCurrent: () => boolean;
  trigger: () => HTMLElement | null;
};

type MenuAction = OverflowAction & { palette?: false };

type ChatCommandsSnapshot = {
  identity: ChatCommandIdentity;
  rows: readonly MenuAction[];
};

let snapshot: ChatCommandsSnapshot | null = null;
const listeners = new Set<() => void>();

export function subscribeThisChatCommands(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readThisChatCommands() {
  return snapshot;
}

function publish(next: ChatCommandsSnapshot | null) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function commandRows(rows: readonly MenuAction[]): MenuAction[] {
  return rows.flatMap<MenuAction>((row) => {
    if (row.palette === false || row.toggle) return [];
    if (row.folded)
      return commandRows(row.folded).map((child) => ({
        ...child,
        disabled: row.disabled || child.disabled,
      }));
    if (row.choices)
      return row.choices.map((choice) => ({
        ...choice,
        label: `${row.label} ${choice.label}`,
        disabled: row.disabled,
      }));
    return [row];
  });
}

export function usePublishThisChatCommands(
  identity: ChatCommandIdentity | undefined,
  menuActions: readonly MenuAction[],
  paletteOnly: readonly MenuAction[] = [],
) {
  useLayoutEffect(() => {
    if (!identity) return;
    const next = {
      identity,
      rows: commandRows([...menuActions, ...paletteOnly]),
    };
    publish(next);
    return () => {
      if (snapshot === next) publish(null);
    };
  }, [identity, menuActions, paletteOnly]);
}

export function runThisChatCommand(key: string, action: string) {
  const current = readThisChatCommands();
  if (!current || current.identity.key !== key || !current.identity.isCurrent())
    return;
  const row = current.rows.find((candidate) => candidate.key === action);
  const trigger = current.identity.trigger();
  if (row && !row.disabled && trigger?.isConnected) row.onSelect(trigger);
}
