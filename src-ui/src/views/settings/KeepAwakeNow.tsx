import './KeepAwakeNow.css';
import {
  type KeepAwakeStatus,
  useKeepAwakeQuery,
} from '@kontourai/station-sdk';

const REFRESH_MS = 10_000;

const counted = (count: number, one: string) =>
  `${count} ${count === 1 ? one : `${one}s`}`;

function workingNow({ work }: KeepAwakeStatus): string {
  const parts = [
    work.chats && counted(work.chats, 'chat'),
    work.automations && counted(work.automations, 'automation'),
    work.jobs && counted(work.jobs, 'job'),
  ].filter(Boolean);
  if (parts.length === 0) return 'Awake now: work has just finished.';
  const total = work.chats + work.automations + work.jobs;
  const last = parts.pop();
  const list = parts.length ? `${parts.join(', ')} and ${last}` : last;
  return `Awake now: ${list} ${total === 1 ? 'is' : 'are'} working.`;
}

const UNAVAILABLE: Record<string, string> = {
  darwin: 'macOS didn’t accept it. Station keeps trying.',
  linux: 'This needs systemd’s login service. Station keeps trying.',
  win32:
    'Windows refused, which an organization’s rules can do. Station keeps trying.',
};

/** Why the Station computer is or isn't awake, for someone who wonders. */
export function keepAwakeSentence(status: KeepAwakeStatus): string {
  switch (status.state) {
    case 'awake':
      return status.platform === 'linux'
        ? `${workingNow(status)} Your desktop’s own sleep timer may still apply.`
        : workingNow(status);
    case 'battery':
      return `Not kept awake: the battery is at ${status.battery?.percent ?? status.batteryFloorPercent}%.`;
    case 'unavailable':
      return `Can’t keep this computer awake. ${UNAVAILABLE[status.platform] ?? 'Station doesn’t know how to on this system.'}`;
    case 'starting':
      return 'Work is starting.';
    case 'idle':
      return 'Nothing is running now, so it can sleep.';
    case 'off':
      return 'It can sleep while agents work.';
  }
}

/** Its line is always there, so nothing below moves when the answer changes. */
export function KeepAwakeNow() {
  const status = useKeepAwakeQuery(undefined, { refetchInterval: REFRESH_MS });
  if (status.data === null) return null;
  return (
    <span className="keep-awake-now">
      {status.data ? keepAwakeSentence(status.data) : '\u00a0'}
    </span>
  );
}
