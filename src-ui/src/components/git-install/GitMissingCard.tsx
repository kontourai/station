import { useGitReadiness } from '@kontourai/station-sdk/engine-setup';
import { type ReactNode, useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { ConfirmModal } from '../modals/ConfirmModal';
import { SkeletonBlock } from '../state';
import { AttachedNotice } from '../state/AttachedNotice';
import { CopyCommand } from './CopyCommand';
import { useGitInstall } from './useGitInstall';
import './GitInstall.css';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/**
 * In place of what needs Git, on a computer without it: one press installs it,
 * and the view goes on by itself. `fallback` is for anyone but the Station
 * operator, and for an older host.
 */
export function GitMissingCard({
  fallback,
  onArrived,
  why = 'Station needs it to show what your agents change.',
}: {
  fallback: ReactNode;
  /** What is waiting for it. */
  why?: string;
  /** Beside the folder's own reads, which are read again in any case. */
  onArrived?: () => void;
}) {
  const scope = useHostRequestAuthorityScope();
  return scope ? (
    <ScopedCard
      key={`${scope.apiBase}:${scope.authorityKey}`}
      scope={scope}
      fallback={fallback}
      onArrived={onArrived}
      why={why}
    />
  ) : (
    fallback
  );
}

function ScopedCard({
  scope,
  fallback,
  onArrived,
  why,
}: {
  scope: Scope;
  fallback: ReactNode;
  why: string;
  onArrived: (() => void) | undefined;
}) {
  const { query, arrived } = useGitReadiness(scope);
  const git = useGitInstall({
    scope,
    plan: query.data?.install,
    ready: query.data?.ready === true,
    onArrived: () => {
      arrived();
      onArrived?.();
    },
  });
  const [showSteps, setShowSteps] = useState(false);
  const [clearing, setClearing] = useState(false);
  const stepsId = useId();
  if (query.isPending || git.isAsking) return <SkeletonBlock />;
  // What is being installed comes first, whatever Git says meanwhile.
  if (!git.running) {
    // Git is there: the view that asked for it is on its way.
    if (query.data?.ready) return <SkeletonBlock />;
    if (!query.data?.install) return fallback;
  }
  return (
    <section className="git-install" aria-label={git.missing}>
      <h3 className="git-install__title">{git.missing}</h3>
      <p className="git-install__line">{why}</p>
      <div className="git-install__actions">
        <Button variant="primary" pending={git.waiting} onClick={git.press}>
          {git.waiting ? git.waitingLabel : git.label}
        </Button>
        {git.unclear ? (
          <Button onClick={() => setClearing(true)}>It has ended</Button>
        ) : git.waiting ? (
          <Button pending={git.stopping} onClick={git.stop}>
            {git.stopLabel}
          </Button>
        ) : null}
      </div>
      {git.comesWith ? (
        <p className="git-install__line">{git.comesWith}</p>
      ) : null}
      {git.command ? (
        <>
          <DisclosureToggle
            className="git-install__toggle"
            expanded={showSteps}
            onToggle={() => setShowSteps((value) => !value)}
            controls={stepsId}
          >
            What will run
          </DisclosureToggle>
          {showSteps ? (
            <span id={stepsId} className="git-install__command">
              <code>{git.command}</code>
              <CopyCommand text={git.command} />
            </span>
          ) : null}
        </>
      ) : null}
      <HasInstallerEnded
        isOpen={clearing}
        onClose={() => setClearing(false)}
        git={git}
      />
      {/* Last, so its place is no gap while it is empty and nothing moves. */}
      <AttachedNotice notice={git.notice} className="git-install__notice" />
    </section>
  );
}

/** A person says that an installer is over which Station can't see any more. */
export function HasInstallerEnded({
  isOpen,
  onClose,
  git,
}: {
  isOpen: boolean;
  onClose: () => void;
  git: Pick<ReturnType<typeof useGitInstall>, 'hostName' | 'clear'>;
}) {
  return (
    <ConfirmModal
      isOpen={isOpen}
      title={`Has the installer ended on ${git.hostName}?`}
      message="Station can’t see it any more. If it still runs, another installation could get in its way."
      confirmLabel="It has ended"
      cancelLabel="Cancel"
      onCancel={onClose}
      onConfirm={() => {
        onClose();
        git.clear();
      }}
    />
  );
}
