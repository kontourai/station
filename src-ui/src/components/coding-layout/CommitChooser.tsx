import {
  type CodingChangedFile,
  type GitReadLocation,
  useCodingChangesQuery,
  useGitCommitMutation,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { useId, useRef, useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { copyToClipboard } from '../../lib/clipboard';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { PageCallout } from '../PageCallout';
import { LastingState } from '../state';
import { AttachedNotice } from '../state/AttachedNotice';
import { useCommitChoices } from './commit-choices';
import './CommitChooser.css';

const CHANGE_WORDS: Record<CodingChangedFile['change'], string> = {
  new: 'New',
  changed: 'Changed',
  deleted: 'Deleted',
};

/** A filter helps once the list no longer fits on one screen. */
const FILTER_FROM = 9;

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

/** What the commit box has to say, and the one thing to press about it. */
interface CommitNotice {
  title: string;
  body?: string;
  /** `keep` leaves the notice open to say what the press did. */
  action?: { label: string; run: () => void; keep?: boolean };
}

/** A commit that worked, for the notice under the box. */
export interface CommitResult {
  title: string;
  /** What needs reading; without it the notice closes by itself. */
  body?: string;
}

const AUTHOR_COMMANDS =
  'git config --global user.name "Your name"\ngit config --global user.email "you@example.com"';

/** The new files the server would not commit, when that is why it refused. */
function secretPaths(error: StationHttpError): string[] {
  const files = (error.details as { files?: Array<{ path?: unknown }> })?.files;
  return (Array.isArray(files) ? files : [])
    .map(({ path }) => path)
    .filter((path): path is string => typeof path === 'string');
}

/**
 * What Commit will record, file by file, and the button that records it. The
 * list, the patch below it and the revision sent with the commit are one
 * read, so nothing is committed that was not shown here.
 */
export function CommitChooser({
  location,
  disabled,
  onStart,
  onEdit,
  onChooseBranch,
  onCommitted,
}: {
  location: GitReadLocation;
  disabled: boolean;
  /** Commit was pressed, whether or not it can go ahead. */
  onStart: () => void;
  /** The next commit is being put together. */
  onEdit: () => void;
  /** Open the branch menu, for a repository that is not on a branch. */
  onChooseBranch: () => void;
  onCommitted: (result: CommitResult) => void;
}) {
  const changes = useCodingChangesQuery(location);
  const [filter, setFilter] = useState('');
  const { apiBase } = useApiBase();
  const {
    message,
    setMessage,
    choices,
    choose: remember,
    recordedTicks,
  } = useCommitChoices(apiBase, location);
  const settle = () => {
    recordedTicks();
    setMessage('');
  };
  // Also when another folder's commit box stands here by the time it is done:
  // the message and the ticks are kept for the folder this commit went to.
  const commit = useGitCommitMutation(location, { onSuccess: settle });
  const headingId = useId();

  const all = changes.data?.files ?? [];
  const nested = changes.data?.nested ?? [];
  const undrawn = new Set(changes.data?.undrawn);
  const revision = changes.data?.revision ?? null;
  /** The list a commit just recorded, until the next read replaces it. */
  const [recorded, setRecorded] = useState<{
    revision: string;
    paths: ReadonlySet<string>;
  } | null>(null);
  const settling =
    recorded !== null && recorded.revision === revision && changes.isFetching;
  if (recorded && revision !== null && recorded.revision !== revision) {
    setRecorded(null);
    setFilter('');
  }
  const isChosen = (file: CodingChangedFile) =>
    settling
      ? recorded.paths.has(file.path)
      : (choices[file.path] ?? !file.concern);
  const chosen = all.filter(isChosen);
  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? all.filter(({ path }) => path.toLowerCase().includes(needle))
    : all;
  const choose = (list: readonly CodingChangedFile[], value: boolean) => {
    answered();
    remember(list, value);
  };
  /** Chosen, and about to be committed, but hidden by the filter. */
  const unseen = needle
    ? chosen.filter((file) => !shown.includes(file)).length
    : 0;
  const allShownChosen = shown.length > 0 && shown.every(isChosen);

  const locked = disabled || commit.isPending || settling;
  const messageRef = useRef<HTMLInputElement>(null);
  /** What the last press still needed; a refusal comes from the commit itself. */
  const [asked, setAsked] = useState<'files' | 'message' | null>(null);
  /** Each press is its own answer: a repeated one appears and is read again. */
  const [attempt, setAttempt] = useState(0);
  /** Presses the notice on screen has answered. */
  const [tries, setTries] = useState(1);
  const [dismissed, setDismissed] = useState(-1);
  /** What copying the commands came to, for the press it was offered by. */
  const [copied, setCopied] = useState<{ attempt: number; ok: boolean }>();

  function refusal(error: Error): CommitNotice {
    const code = error instanceof StationHttpError ? error.code : undefined;
    const title = 'Nothing was committed';
    switch (code) {
      case 'changes-moved':
        return {
          title: `${title}: the files changed`,
          body: 'The list above is the new one. Check it, then commit again.',
        };
      case 'partial-merge':
        return {
          title,
          body: 'A merge, cherry-pick or revert is unfinished, and Git records it as a whole.',
          action: { label: 'Choose all files', run: () => choose(all, true) },
        };
      case 'detached-head':
        return {
          title,
          body: 'This repository is not on a branch.',
          action: { label: 'Choose a branch', run: onChooseBranch },
        };
      case 'no-author': {
        const answer = copied?.attempt === attempt ? copied : undefined;
        return {
          title,
          body: answer?.ok
            ? 'Copied. Put in your name and email, then run them in Terminal.'
            : answer
              ? 'Couldn’t copy. Run git config --global user.name, then user.email, in Terminal.'
              : 'Git on the computer Station runs on does not know your name and email yet.',
          action: {
            label: answer?.ok ? 'Copy again' : 'Copy the commands',
            keep: true,
            run: () =>
              void copyToClipboard(AUTHOR_COMMANDS).then((ok) =>
                setCopied({ attempt, ok }),
              ),
          },
        };
      }
      case 'secrets': {
        const secrets = secretPaths(error as StationHttpError);
        return {
          title,
          // How many, not which: the list above unticks them once left out.
          body:
            secrets.length > 1
              ? `${files(secrets.length)} look like secrets.`
              : `${secrets[0] ?? 'A file'} looks like a secret.`,
          ...(secrets.length > 0 && {
            action: {
              label: secrets.length > 1 ? 'Leave them out' : 'Leave it out',
              run: () =>
                choose(
                  all.filter(({ path }) => secrets.includes(path)),
                  false,
                ),
            },
          }),
        };
      }
      default:
        return {
          title,
          body:
            code && error.message
              ? error.message
              : describeStationFailure(error).body,
        };
    }
  }
  // Gone with its cause: a chosen file, a written message, or any change to
  // the commit a refusal was about.
  const notice: CommitNotice | null =
    dismissed === attempt || commit.isPending
      ? null
      : asked === 'files'
        ? chosen.length > 0
          ? null
          : {
              title: 'Choose at least one file',
              action: { label: 'Choose all', run: () => choose(all, true) },
            }
        : asked === 'message'
          ? message.trim()
            ? null
            : { title: 'Write a message first' }
          : commit.error
            ? refusal(commit.error)
            : null;
  const answered = () => {
    if (!asked) setDismissed(attempt);
    onEdit();
  };

  const save = () => {
    if (locked || !revision) return;
    setAttempt((count) => count + 1);
    setTries((count) => (notice ? count + 1 : 1));
    onStart();
    if (chosen.length === 0) {
      setAsked('files');
      return;
    }
    if (!message.trim()) {
      setAsked('message');
      messageRef.current?.focus();
      return;
    }
    setAsked(null);
    commit.mutate(
      {
        message: message.trim(),
        revision,
        paths: chosen.map(({ path }) => path),
      },
      {
        onSuccess: ({ changedByHook = [] }) => {
          setRecorded({
            revision,
            paths: new Set(chosen.map(({ path }) => path)),
          });
          settle();
          onCommitted({
            title: `Committed ${files(chosen.length)}`,
            ...(changedByHook.length > 0 && {
              body: `A Git hook also changed ${changedByHook.length === 1 ? changedByHook[0] : files(changedByHook.length)}.`,
            }),
          });
        },
      },
    );
  };

  return (
    <section className="commit-chooser" aria-labelledby={headingId}>
      <div className="commit-chooser__head">
        <h3 id={headingId} className="commit-chooser__title">
          {changes.data
            ? `${chosen.length} of ${files(all.length)} chosen`
            : 'Files to commit'}
        </h3>
        {unseen > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="commit-chooser__unseen"
            disabled={locked}
            aria-label={`${unseen} chosen, not shown here. Show all files`}
            onClick={() => setFilter('')}
          >
            {`${unseen} chosen, not shown here`}
          </Button>
        )}
        {all.length > 1 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={locked || shown.length === 0}
            onClick={() => choose(shown, !allShownChosen)}
          >
            {allShownChosen ? 'Choose none' : 'Choose all'}
          </Button>
        )}
      </div>
      {all.length >= FILTER_FROM && (
        <input
          type="search"
          className="branch-toolbar__commit-input commit-chooser__filter"
          aria-label="Filter files to commit"
          placeholder="Filter files"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}
      {all.length + nested.length > 0 && (
        <ul className="commit-chooser__files" aria-labelledby={headingId}>
          {shown.map((file) => (
            <li key={file.path}>
              <Checkbox
                checked={isChosen(file)}
                disabled={locked}
                onChange={(value) => choose([file], value)}
              >
                <span className="commit-chooser__file">
                  <span className="commit-chooser__change">
                    {CHANGE_WORDS[file.change]}
                  </span>
                  <span className="commit-chooser__path" title={file.path}>
                    {/* The end names the file, so the start gives way. */}
                    <bdi>{file.path}</bdi>
                  </span>
                  <span className="commit-chooser__tags">
                    {file.staged && (
                      <span className="commit-chooser__tag">Staged</span>
                    )}
                    {/* One tag for a risky file, so ticking it moves no row; the
                        note under the patch names it too. */}
                    {undrawn.has(file.path) && !file.concern && (
                      <span className="commit-chooser__tag">
                        Contents not shown below
                      </span>
                    )}
                    {file.concern && (
                      <span className="commit-chooser__tag commit-chooser__tag--look">
                        {isChosen(file)
                          ? `Check first: ${file.concern}`
                          : `Left out: ${file.concern}`}
                      </span>
                    )}
                  </span>
                </span>
              </Checkbox>
            </li>
          ))}
          {needle && shown.length === 0 && (
            <li className="commit-chooser__row">Nothing matches this filter</li>
          )}
          {!needle &&
            nested.map((path) => (
              <li key={path} className="commit-chooser__row">
                <span className="commit-chooser__change">Left out</span>
                <span className="commit-chooser__path" title={path}>
                  <bdi>{path}</bdi>
                </span>
                <span className="commit-chooser__tags">
                  A repository of its own
                </span>
              </li>
            ))}
        </ul>
      )}
      <div className="branch-toolbar__commit commit-chooser__save">
        <input
          ref={messageRef}
          type="text"
          className="branch-toolbar__commit-input"
          aria-label="Commit message"
          placeholder={
            changes.isLoading ? 'Reading changes…' : 'Commit message'
          }
          value={message}
          disabled={locked}
          onChange={(event) => {
            answered();
            setMessage(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
              event.preventDefault();
              save();
            }
          }}
        />
        <Button
          variant="primary"
          size="sm"
          className="branch-toolbar__commit-btn"
          disabled={locked || !revision}
          pending={commit.isPending}
          pendingLabel="Committing…"
          onClick={save}
        >
          {settling
            ? 'Committed'
            : chosen.length > 0
              ? `Commit ${files(chosen.length)}`
              : 'Commit'}
        </Button>
        <AttachedNotice
          place="over"
          className="commit-chooser__notice"
          notice={
            notice && {
              tone: 'warning',
              text: notice.title,
              detail: notice.body,
              attempt: tries,
              action: notice.action && {
                label: notice.action.label,
                onClick: () => {
                  if (!notice.action?.keep) setDismissed(attempt);
                  notice.action?.run();
                },
              },
              onDismiss: () => setDismissed(attempt),
            }
          }
        />
      </div>
      <LastingState>
        {changes.data && revision === null && (
          <PageCallout calloutId="commit-station-old" ariaLabel="Commit">
            This Station is too old to commit chosen files. Update it, or commit
            from a terminal.
          </PageCallout>
        )}
      </LastingState>
    </section>
  );
}
