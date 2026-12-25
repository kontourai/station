import type { RequiredSlot } from '@kontourai/station-contracts/required-slots';
import { usePluginsQuery } from '@kontourai/station-sdk';
import { SAFE_MODE_PATH } from '../app-shell/shellBootAdmission';
import {
  useChangeShellRecovery,
  useShellRecovery,
} from '../app-shell/useShellRecovery';
import { Button } from '../components/Button';
import { PageFrame } from '../components/page-frame/PageFrame';
import { Empty, ErrorState, SkeletonList } from '../components/state';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import './page-layout.css';

export function SafeModeView({
  failedSlot,
}: {
  failedSlot: RequiredSlot | null;
}) {
  const scope = useHostRequestAuthorityScope();
  const recovery = useShellRecovery(scope);
  const supported = recovery.data?.kind === 'supported' ? recovery.data : null;
  const canManage = supported?.canManage === true;
  const plugins = usePluginsQuery({
    enabled: canManage,
    refetchOnMount: 'always',
  });
  const change = useChangeShellRecovery();
  const leave = async () => {
    if (supported?.bootRequested) {
      try {
        await change.mutateAsync({ action: 'leave' });
      } catch {
        return;
      }
    }
    window.location.replace('/');
  };
  const failedSurface = failedSlot === 'home' ? 'Home' : 'Inbox/Chat';

  return (
    <main className="content-view">
      <PageFrame
        routeIdentity={SAFE_MODE_PATH}
        spec={{
          eyebrow: 'Station',
          title: 'Safe mode',
          subtitle: failedSlot
            ? `${failedSurface} couldn't load. Plugin browser code is paused.`
            : 'Plugin browser code is paused.',
        }}
      >
        <div className="content-stack">
          {(!supported?.bootRequested || canManage) && (
            <Button onClick={() => void leave()} disabled={change.isPending}>
              Leave Safe mode
            </Button>
          )}
          {change.isError && (
            <ErrorState
              variant="compact"
              title="Unable to save the recovery change"
            />
          )}
          <section aria-labelledby="safe-mode-plugins">
            <h2 id="safe-mode-plugins">Installed plugins</h2>
            {!scope || (supported && !canManage) ? (
              <p>Sign in as the Station operator to manage plugins.</p>
            ) : recovery.unanswered ? (
              <ErrorState
                title="Station hasn't said yet who may manage plugins. It keeps trying."
                action={
                  <Button onClick={() => void recovery.askNow()}>
                    Try now
                  </Button>
                }
              />
            ) : recovery.isPending ? (
              <SkeletonList count={2} label="Checking Station access" />
            ) : !canManage ? (
              <p>Update this Station to manage plugins in Safe mode.</p>
            ) : plugins.isPending ? (
              <SkeletonList count={2} label="Loading installed plugins" />
            ) : plugins.isError ? (
              <ErrorState
                title="Couldn't load installed plugins"
                action={
                  <Button onClick={() => void plugins.refetch()}>Retry</Button>
                }
              />
            ) : plugins.data.length === 0 ? (
              <Empty label="Installed plugin list is empty" />
            ) : (
              <ul className="content-stack" aria-label="Installed plugins">
                {plugins.data.map((plugin) => {
                  const rejected = 'status' in plugin;
                  const disabled = !rejected && plugin.browserDisabled === true;
                  return (
                    <li key={plugin.name}>
                      <strong>
                        {rejected
                          ? plugin.name
                          : plugin.displayName || plugin.name}
                      </strong>
                      <p>
                        {rejected
                          ? 'Installation could not be read.'
                          : `${plugin.version}${disabled ? ' · Browser code disabled' : ''}`}
                      </p>
                      {!rejected && plugin.hasBundle && (
                        <Button
                          disabled={change.isPending}
                          onClick={() =>
                            change.mutate({
                              name: plugin.name,
                              enabled: disabled,
                            })
                          }
                        >
                          {disabled
                            ? 'Enable browser code'
                            : 'Disable browser code'}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </PageFrame>
    </main>
  );
}
