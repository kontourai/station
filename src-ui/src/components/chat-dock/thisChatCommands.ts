import { useLayoutEffect, useRef } from 'react';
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

/**
 * What a palette row shows and whether it runs: every plain field of the
 * row. Handlers and drawn nodes are left out; they are read at run time.
 */
function rowSignature(rows: readonly MenuAction[]): string {
  return JSON.stringify(
    rows.map((row) =>
      Object.entries(row).filter(
        ([, value]) =>
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean',
      ),
    ),
  );
}

/**
 * Publishes the focused chat's rows for the palette. It republishes only when
 * what a row shows, or the chat's identity, changes, never merely because
 * the dock rendered again; a row's handler and the identity's checks are read
 * from the latest render when the palette runs it.
 */
export function usePublishThisChatCommands(
  identity: ChatCommandIdentity | undefined,
  menuActions: readonly MenuAction[],
  paletteOnly: readonly MenuAction[] = [],
) {
  const rows = commandRows([...menuActions, ...paletteOnly]);
  const latestRows = useRef(rows);
  latestRows.current = rows;
  const latestIdentity = useRef(identity);
  latestIdentity.current = identity;
  const identityKey = identity?.key;
  const signature = rowSignature(rows);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` stands for the rows' content; the rows themselves are read from the ref
  useLayoutEffect(() => {
    if (identityKey === undefined) return;
    const next: ChatCommandsSnapshot = {
      identity: {
        key: identityKey,
        isCurrent: () =>
          latestIdentity.current?.key === identityKey &&
          latestIdentity.current.isCurrent(),
        trigger: () => latestIdentity.current?.trigger() ?? null,
      },
      rows: latestRows.current.map((row) => ({
        ...row,
        onSelect: (trigger: HTMLElement) =>
          latestRows.current
            .find((candidate) => candidate.key === row.key)
            ?.onSelect(trigger),
      })),
    };
    publish(next);
    return () => {
      if (snapshot === next) publish(null);
    };
  }, [identityKey, signature]);
}

export function runThisChatCommand(key: string, action: string) {
  const current = readThisChatCommands();
  if (!current || current.identity.key !== key || !current.identity.isCurrent())
    return;
  const row = current.rows.find((candidate) => candidate.key === action);
  const trigger = current.identity.trigger();
  if (row && !row.disabled && trigger?.isConnected) row.onSelect(trigger);
}
