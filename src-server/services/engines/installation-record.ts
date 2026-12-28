/**
 * The one thing Station knows about installations: a record with a state, and
 * the only ways it changes.
 *
 * There is one record, so one installation at a time, whatever is installed.
 * Its number goes up with every accepted start and with every stop of nothing,
 * so a request that was sent before that matches no more, however late it
 * arrives. `move` decides alone and at once; nothing waits between looking at
 * the record and changing it.
 */
import type {
  InstallationRecord,
  InstallationResult,
} from '@kontourai/station-contracts/acp';

export type InstallationEvent =
  /** Somebody who may presses Install. */
  | {
      kind: 'start';
      number: string;
      tool: { id: string; name: string };
      startedFrom?: string;
      download?: true;
      cannotStop?: true;
    }
  /** Somebody who may presses Stop, or Station's own limits do. */
  | { kind: 'stop'; number: string }
  /** What it needs was found, and it has begun: a process, or a download. */
  | { kind: 'begun'; number: string; terminalId?: string }
  /** It never began. */
  | { kind: 'not-begun'; number: string; reason: string }
  /** The process and what it started are gone. */
  | { kind: 'gone'; number: string; result: InstallationResult }
  /** Station can't tell whether they are. */
  | { kind: 'unclear'; number: string }
  /** A person says that it's over, where Station can't tell. */
  | { kind: 'clear'; number: string };

/** `<this start of the server>.<counter>`; both sides only compare it. */
export function nextNumber(number: string): string {
  const at = number.lastIndexOf('.') + 1;
  return `${number.slice(0, at)}${Number(number.slice(at)) + 1}`;
}

/** The record after an event, or null: refused, and nothing has changed. */
export function move(
  record: InstallationRecord,
  event: InstallationEvent,
): InstallationRecord | null {
  if (event.number !== record.number) return null;
  const idle = record.state === 'none' || record.state === 'ended';
  switch (event.kind) {
    case 'start': {
      if (!idle) return null;
      const { tool, startedFrom, download, cannotStop } = event;
      return {
        state: 'preparing',
        number: nextNumber(record.number),
        tool,
        ...(startedFrom ? { startedFrom } : {}),
        ...(download ? { download } : {}),
        ...(cannotStop ? { cannotStop } : {}),
      };
    }
    case 'stop':
      // A start that is still on its way was sent for the old number.
      if (idle) return { ...record, number: nextNumber(record.number) };
      return record.state === 'ending' || record.cannotStop
        ? null
        : { ...record, state: 'ending' };
    case 'begun': {
      const { terminalId } = event;
      if (record.state === 'preparing')
        return {
          ...record,
          state: 'running',
          ...(terminalId ? { terminalId } : {}),
        };
      // Stopped while it began: it has a process now, and that is ended.
      return record.state === 'ending' && !record.terminalId && terminalId
        ? { ...record, terminalId }
        : null;
    }
    case 'not-begun':
      return record.state === 'preparing'
        ? ended(record, { exitCode: null, reason: event.reason })
        : record.state === 'ending' && !record.terminalId
          ? ended(record, { exitCode: null, stopped: true })
          : null;
    case 'gone':
      return record.state === 'running'
        ? ended(record, event.result)
        : record.state === 'ending' && (record.terminalId || record.download)
          ? ended(record, { ...event.result, exitCode: null, stopped: true })
          : null;
    case 'unclear':
      return (record.state === 'running' || record.state === 'ending') &&
        record.terminalId &&
        !record.unclear
        ? { ...record, state: 'ending', unclear: true }
        : null;
    case 'clear':
      return record.state === 'ending' && record.unclear
        ? ended(record, { exitCode: null, cleared: true })
        : null;
  }
}

function ended(
  {
    unclear: _known,
    download: _done,
    cannotStop: _over,
    ...record
  }: InstallationRecord,
  result: InstallationResult,
): InstallationRecord {
  return { ...record, state: 'ended', result };
}
