import {
  type TrackChangesFailure,
  type TrackChangesOffer,
  type TrackChangesRefusal,
  useTrackChanges,
} from '@kontourai/station-sdk/track-changes';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { GitMissingCard } from '../git-install/GitMissingCard';
import '../git-install/GitInstall.css';
import { Empty, SkeletonBlock } from '../state';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';
import { LeavesOut, Names, WHERE_IT_IS } from './TrackedFolder';
import './TrackChangesCard.css';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

const AGENT_BUSY_MS = 5_000;

const FAILED: Record<TrackChangesFailure, { text: string; detail: string }> = {
  'no-room': {
    text: 'The disk is full',
    detail: 'Make room on it, then try again.',
  },
  'read-only': {
    text: 'Station may not write in this folder',
    detail: 'Change its access, then try again.',
  },
  'too-slow': {
    text: 'Saving took too long',
    detail: 'Try again when the computer has less to do.',
  },
  changed: {
    text: 'Files changed while they were saved',
    detail: 'Nothing was saved. Try again when they are at rest.',
  },
  'not-private': {
    text: 'This disk can’t keep a history private',
    detail:
      'Others on the Station computer could read it. Choose a folder on another disk.',
  },
  'not-allowed': {
    text: 'The Project or your access changed meanwhile',
    detail: 'Nothing was saved. Look at the Project, then try again.',
  },
  failed: { text: 'The first snapshot wasn’t saved', detail: 'Try again.' },
};

interface RefusalText {
  text: string;
  detail: (offer: Extract<TrackChangesOffer, { state: 'refused' }>) => string;
  /** Another folder of the same computer would help. */
  choose?: true;
}

const REFUSED: Record<TrackChangesRefusal, RefusalText> = {
  'not-a-project-folder': {
    text: 'Changes aren’t tracked here',
    detail: () => 'Choose the folder of one project.',
    choose: true,
  },
  'station-folder': {
    text: 'Station keeps its own data here',
    detail: () => 'Choose another folder.',
    choose: true,
  },
  'too-many-files': {
    text: 'Too many files to track here',
    detail: ({ found, limit }) =>
      `${
        found && limit
          ? `There are ${found.toLocaleString()}, and up to ${limit.toLocaleString()} can be saved. `
          : ''
      }Choose the folder of one project.`,
    choose: true,
  },
  'too-large': {
    text: 'Too much to track here',
    detail: () =>
      'The files are larger than 2 GB together. Choose the folder of one project.',
    choose: true,
  },
  'other-version-control': {
    text: 'Another version control system tracks this folder',
    detail: () => 'Station shows changes from Git only.',
  },
  'repositories-inside': {
    text: 'The repositories are inside this folder',
    detail: () => 'Choose one of them to see its changes.',
    choose: true,
  },
  unreadable: {
    text: 'Station can’t read every file here',
    detail: ({ path }) =>
      path
        ? `It may not open “${path}”. Change its access, or name it in .gitignore.`
        : 'Changes are tracked only where Station can read the whole folder.',
  },
  'needs-other-tools': {
    text: 'Use Git yourself here',
    detail: ({ path }) =>
      `${path ? `“${path}”` : 'A file'} needs a tool such as Git LFS.`,
  },
  'too-many-left-out': {
    text: 'Too many files here look like secrets',
    detail: ({ found }) =>
      `${found ? `${found.toLocaleString()} would have to stay out. ` : ''}Name their folder in .gitignore, then look again.`,
  },
};

/**
 * "Changes" of a Project folder without a history: one card, one press.
 * Installs Git if it is missing and saves how the folder looks now; then the
 * pane shows changes by itself. The saving goes on when the card is closed,
 * and a card opened meanwhile follows it.
 *
 * `fallback` is what the pane says when there is nothing to offer here: to
 * anyone but the Station operator, and on an older host.
 */
export function TrackChangesCard({
  projectSlug,
  workingDir,
  onChooseFolder,
  fallback,
}: {
  projectSlug: string;
  /** The folder the pane shows. */
  workingDir: string;
  onChooseFolder: () => void;
  fallback: ReactNode;
}) {
  const scope = useHostRequestAuthorityScope();
  return scope ? (
    <ScopedCard
      key={`${scope.apiBase}:${scope.authorityKey}:${projectSlug}:${workingDir}`}
      scope={scope}
      projectSlug={projectSlug}
      workingDir={workingDir}
      onChooseFolder={onChooseFolder}
      fallback={fallback}
    />
  ) : (
    fallback
  );
}

function ScopedCard({
  scope,
  projectSlug,
  workingDir,
  onChooseFolder,
  fallback,
}: {
  scope: Scope;
  projectSlug: string;
  workingDir: string;
  onChooseFolder: () => void;
  fallback: ReactNode;
}) {
  const { offer, start, folderChanged } = useTrackChanges(
    projectSlug,
    workingDir,
    scope,
  );
  const view = offer.data;
  // Saved: the card stays until the pane has read the folder again.
  const saved = useRef(false);
  if (view?.state === 'saving') saved.current = true;
  // The pane shows this card where it knows of no history. If there is one by
  // now, made here or by anybody, what the pane knows is old.
  const none = view?.state === 'none';
  useEffect(() => {
    if (none) folderChanged();
  }, [none, folderChanged]);
  if (offer.isPending) return <SkeletonBlock />;
  if (view?.state === 'refused') {
    const { text, detail, choose } =
      REFUSED[view.reason] ?? REFUSED['not-a-project-folder'];
    return (
      <Empty
        variant="compact"
        label={text}
        description={detail(view)}
        action={
          choose ? (
            <Button variant="secondary" size="sm" onClick={onChooseFolder}>
              Choose folder
            </Button>
          ) : undefined
        }
      />
    );
  }
  const saving =
    view?.state === 'saving' || (view?.state === 'none' && saved.current);
  if (none && start.data?.state === 'look-again')
    return (
      <Empty
        variant="compact"
        label="This folder already has a version history"
        description="Station leaves it alone."
      />
    );
  if (view?.state !== 'offer' && !saving) return fallback;
  return (
    <Card
      offer={view?.state === 'offer' ? view : null}
      start={start}
      onGitArrived={() => void offer.refetch()}
    />
  );
}

/** What the press does, in plain steps: nothing here is meant to be typed. */
function Steps({
  id,
  offer,
}: {
  id: string;
  offer: Extract<TrackChangesOffer, { state: 'offer' }>;
}) {
  return (
    <ol id={id} className="track-changes__steps">
      <li>
        Saves {offer.files === undefined ? 'the files' : filesOf(offer.files)}{' '}
        here as “Starting point”, in a new <code>.git</code> folder that only
        you can open. Your own files stay as they are.
      </li>
      <li>
        Leaves out files that often hold secrets, very large ones, and what your
        .gitignore names.
        {offer.leavesOut.length > 0 ? (
          <>
            {' '}
            Here: <Names {...offer} />
          </>
        ) : null}
      </li>
      <li>
        You can stop tracking until something else is saved. The history then
        moves to a folder of its own, and nothing is deleted.
      </li>
    </ol>
  );
}

const filesOf = (files: number) =>
  files === 1 ? 'the one file' : `the ${files.toLocaleString()} files`;

function Card({
  offer,
  start,
  onGitArrived,
}: {
  /** Null while the first snapshot is being saved. */
  offer: Extract<TrackChangesOffer, { state: 'offer' }> | null;
  start: ReturnType<typeof useTrackChanges>['start'];
  onGitArrived: () => void;
}) {
  /** The person pressed; Station goes on until it saves or they stop it. */
  const [wanted, setWanted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [showSteps, setShowSteps] = useState(false);
  const stepsId = useId();
  const { mutate } = start;
  const answer = start.data?.state;
  // An agent works in the folder: once it has finished, the same press goes
  // on, for what the person looked at then.
  const busy = wanted && start.data?.state === 'busy' ? start.data : null;
  const pressed = start.variables;
  useEffect(() => {
    if (!busy || start.isPending) return;
    const timer = setTimeout(() => mutate(pressed), AGENT_BUSY_MS);
    return () => clearTimeout(timer);
  }, [busy, start.isPending, mutate, pressed]);
  const saving = offer === null;
  // Whatever came of the press, it is over now.
  const over = saving || answer === 'look-again' || start.isError;
  useEffect(() => {
    if (over) setWanted(false);
  }, [over]);

  const working = saving || start.isPending || busy !== null;
  const notice = ((): AttachedNoticeMessage | null => {
    if (saving)
      return {
        tone: 'info',
        text: 'Saving the first snapshot',
        detail: 'It goes on when you close this.',
      };
    if (busy)
      return busy.unknown
        ? {
            tone: 'warning',
            text: 'Station can’t tell whether an agent works here',
            detail: 'It looks again by itself.',
          }
        : {
            tone: 'info',
            text: 'An agent is working in this folder',
            detail: 'Tracking starts by itself when it has finished.',
          };
    if (start.error)
      return {
        tone: 'danger',
        text: 'Station didn’t answer',
        detail: 'Try again. It looks first whether tracking has started.',
        attempt,
      };
    if (answer === 'look-again')
      return {
        tone: 'warning',
        text: 'The folder has changed',
        detail: 'Look at it again, then choose Track changes.',
        attempt,
      };
    return offer.failed && !working
      ? { tone: 'danger', ...(FAILED[offer.failed] ?? FAILED.failed), attempt }
      : null;
  })();

  // What a press saves can only be said with Git: first that, then the offer.
  if (offer?.install)
    return (
      <GitMissingCard
        fallback={null}
        onArrived={onGitArrived}
        why="First install Git, then Station shows you what it would track."
      />
    );
  return (
    <section className="git-install" aria-label="Track changes">
      <h3 className="git-install__title">Track changes here?</h3>
      <p className="git-install__line">
        Station saves how this folder looks now, then shows what your agents
        change. {WHERE_IT_IS}
      </p>
      {offer ? (
        <p className="git-install__line">
          A password inside an ordinary file isn’t recognized. It would be saved
          too.
        </p>
      ) : null}
      <div className="git-install__actions">
        <Button
          variant="primary"
          pending={working}
          onClick={() => {
            setAttempt((value) => value + 1);
            setWanted(true);
            start.reset();
            mutate(offer?.fingerprint);
          }}
        >
          {working ? 'Saving…' : 'Track changes'}
        </Button>
        {busy ? <Button onClick={() => setWanted(false)}>Stop</Button> : null}
      </div>
      {offer ? (
        <>
          <LeavesOut {...offer} />
          <DisclosureToggle
            className="git-install__toggle"
            expanded={showSteps}
            onToggle={() => setShowSteps((value) => !value)}
            controls={stepsId}
          >
            What will happen
          </DisclosureToggle>
          {showSteps ? <Steps id={stepsId} offer={offer} /> : null}
        </>
      ) : null}
      {/* Last, so its place is no gap while it is empty and nothing moves. */}
      <AttachedNotice notice={notice} className="git-install__notice" />
    </section>
  );
}
