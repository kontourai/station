import { useEngineInstallTerminal } from '@kontourai/station-sdk/engine-setup';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useOneInstallation } from '../engine-install/useOneInstallation';
import { NativeCard, type NativeCardProps } from './EngineChoice';
import { useWatchInstall } from './install-check';

/**
 * An engine's card with what the host knows of its installer. It loads behind
 * the card, because a Home with an engine never needs it.
 */
export function InstallerCard({
  scope,
  ...props
}: NativeCardProps & {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
}) {
  const { engine, installCheck } = props;
  const { running, record } = useOneInstallation(engine.id, scope);
  const query = useEngineInstallTerminal(engine.id, scope, record);
  const terminal = query.data?.terminal;
  // Home watches the install, so a finish is looked for once whether or not
  // the dialog that shows it is still open.
  useWatchInstall(
    { loaded: query.isSuccess && query.data !== null, terminal },
    () => installCheck.look(engine.id),
  );
  return (
    <NativeCard
      {...props}
      state={{
        access: !query.isSuccess
          ? 'unknown'
          : query.data === null
            ? 'viewer'
            : 'operator',
        running,
        finishedWell: terminal?.status === 'exited' && terminal.exitCode === 0,
        readError: query.isError,
      }}
      onRetryRead={() => void query.refetch()}
      retryPending={query.isFetching}
    />
  );
}
