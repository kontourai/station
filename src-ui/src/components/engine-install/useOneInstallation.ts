import type { InstallationView } from '@kontourai/station-contracts/acp';
import {
  isInstalling,
  useInstallation,
} from '@kontourai/station-sdk/engine-setup';
import { useEffect, useState } from 'react';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

const LOOK_AGAIN_MS = 3_000;
const ARRIVES_WITHIN_MS = 60_000;

const codeOf = (error: Error) =>
  'code' in error ? String(error.code) : undefined;

/**
 * The Station's one installation, seen from the page of one thing that can be
 * installed. The page shows this and never decides what is running.
 */
export function useOneInstallation(id: string, scope: Scope) {
  const { query, change } = useInstallation(scope);
  // Without an answer nobody knows, and the last one may be old.
  const record: InstallationView | null = query.data ?? null;
  const active = isInstalling(record);
  const ours = record?.tool?.id === id;
  const { error, variables, reset } = change;
  const pressedInstall = variables?.command !== undefined;
  // What was refused because something else was being installed is free again.
  const waited = error && codeOf(error) === 'installation-running';
  useEffect(() => {
    if (waited && !active) reset();
  }, [waited, active, reset]);

  // Without an answer the request may still be on its way: look a while longer.
  const lost = error !== null && !('status' in error);
  const { refetch } = query;
  useEffect(() => {
    if (!lost || active) return;
    const timer = setInterval(() => void refetch(), LOOK_AGAIN_MS);
    const enough = setTimeout(() => clearInterval(timer), ARRIVES_WITHIN_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(enough);
    };
  }, [lost, active, refetch]);

  const send = (what: Parameters<typeof change.mutate>[0]) => {
    change.reset();
    change.mutate(what);
  };
  /** A press while nothing is known of the record: it can't be sent. */
  const [unasked, setUnasked] = useState(false);
  const withNumber = (what: Omit<Parameters<typeof send>[0], 'number'>) => {
    setUnasked(!record);
    if (record) send({ ...what, number: record.number });
  };

  /** Said at the button, when the record itself doesn't say it. */
  const said = ((): string | undefined => {
    if (unasked && !record)
      return 'Station didn’t answer, and nothing has started. Try again.';
    if (!error) return undefined;
    if (lost && query.isError)
      return 'Station doesn’t answer. This shows how it stands as soon as it does.';
    if (!pressedInstall)
      return record?.state === 'running' || record?.state === 'preparing'
        ? 'Station didn’t confirm that, and it still runs. Try again.'
        : undefined;
    if (active && ours) return undefined;
    if (codeOf(error) === 'installation-changed')
      return 'Something changed meanwhile. Choose Install again.';
    return lost
      ? 'Station didn’t answer, and nothing has started. Try again.'
      : error.message;
  })();

  const result =
    ours && record?.state === 'ended' ? (record.result ?? null) : null;
  // Station's own limit stops one too, and then says why.
  const stopped =
    result?.stopped === true &&
    !result.installed &&
    (result.failure?.kind ?? 'stopped') === 'stopped';

  return {
    record,
    /** Station has answered, so what is shown is how it stands. */
    isKnown: query.isSuccess,
    /** The first question is still on its way. */
    isAsking: query.isPending,
    /** This one is being prepared, runs or is being ended. */
    running: active && ours,
    /** Something else is. */
    other: active && !ours ? record?.tool?.name : undefined,
    /** Its end, when it was the last one. */
    result,
    /** A person ended it, so it is no failure. */
    stopped,
    pending: change.isPending,
    preparing:
      (active && ours && record?.state === 'preparing') ||
      (change.isPending && pressedInstall),
    said,
    install: (command: string) => withNumber({ id, command }),
    stop: () => withNumber({ method: 'DELETE' }),
    checkAgain: () => withNumber({ path: '/check' }),
    clear: () => withNumber({ path: '/clear' }),
  };
}
