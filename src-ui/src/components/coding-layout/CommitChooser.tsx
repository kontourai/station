import {
  type CodingChangedFile,
  type GitReadLocation,
  useCodingChangesQuery,
  useGitCommitMutation,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { useId, useState } from 'react';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { describeStationFailure } from '../../utils/stationFailure';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import './CommitChooser.css';

const CHANGE_WORDS: Record<CodingChangedFile['change'], string> = {
  new: 'New',
  changed: 'Changed',
  deleted: 'Deleted',
};

/** A filter helps once the list no longer fits on one screen. */
const FILTER_FROM = 9;

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

/** The server's own sentence for a refusal it words for a person. */
function refusal(error: Error): string {
  if (error instanceof StationHttpError && error.code && error.message)
    return error.message;
  return describeStationFailure(error).body;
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
  onCommitted,
}: {
  location: GitReadLocation;
  disabled: boolean;
  onStart: () => void;
  onCommitted: () => void;
}) {
  const changes = useCodingChangesQuery(location);
  const commit = useGitCommitMutation(location);
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState('');
  /** Only what the person changed: a new file follows the default. */
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const headingId = useId();

  const all = changes.data?.files ?? [];
  const nested = changes.data?.nested ?? [];
  const revision = changes.data?.revision ?? null;
  const isChosen = (file: CodingChangedFile) =>
    choices[file.path] ?? !file.concern;
  const chosen = all.filter(isChosen);
  const needle = filter.trim().toLowerCase();
  const shown = needle
    ? all.filter(({ path }) => path.toLowerCase().includes(needle))
    : all;
  const choose = (list: readonly CodingChangedFile[], value: boolean) =>
    setChoices((current) => ({
      ...current,
      ...Object.fromEntries(list.map(({ path }) => [path, value])),
    }));
  const allShownChosen = shown.length > 0 && shown.every(isChosen);

  const locked = disabled || commit.isPending;
  const missing = !revision
    ? null
    : chosen.length === 0
      ? 'Choose at least one file.'
      : !message.trim()
        ? 'Write a message to commit.'
        : null;
  const ready = !locked && revision !== null && missing === null;
  const save = () => {
    if (!ready || !revision) return;
    onStart();
    commit.mutate(
      {
        message: message.trim(),
        revision,
        paths: chosen.map(({ path }) => path),
      },
      {
        onSuccess: () => {
          setMessage('');
          setChoices({});
          setFilter('');
          onCommitted();
        },
      },
    );
  };
  const hooked = commit.data?.changedByHook ?? [];

  return (
    <section className="commit-chooser" aria-labelledby={headingId}>
      <div className="commit-chooser__head">
        <h3 id={headingId} className="commit-chooser__title">
          {changes.data
            ? `${chosen.length} of ${files(all.length)} chosen`
            : 'Files to commit'}
        </h3>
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
      {all.length > 0 && (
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
                  {file.staged && (
                    <span className="commit-chooser__tag">Staged</span>
                  )}
                  {file.concern && (
                    <span className="commit-chooser__tag commit-chooser__tag--look">
                      {isChosen(file)
                        ? `Check first: ${file.concern}`
                        : `Left out: ${file.concern}`}
                    </span>
                  )}
                </span>
              </Checkbox>
            </li>
          ))}
        </ul>
      )}
      {nested.length > 0 && (
        <p className="commit-chooser__note">
          {`Not included: ${nested.join(', ')}, ${nested.length === 1 ? 'a repository of its own' : 'repositories of their own'}.`}
        </p>
      )}
      {needle && shown.length === 0 && (
        <p className="commit-chooser__note">No file matches this filter.</p>
      )}
      <div className="branch-toolbar__commit">
        <input
          type="text"
          className="branch-toolbar__commit-input"
          aria-label="Commit message"
          placeholder={
            changes.isLoading ? 'Reading changes…' : 'Commit message'
          }
          value={message}
          disabled={locked}
          onChange={(event) => setMessage(event.target.value)}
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
          disabled={!ready}
          pending={commit.isPending}
          pendingLabel="Committing…"
          onClick={save}
        >
          {chosen.length > 0 ? `Commit ${files(chosen.length)}` : 'Commit'}
        </Button>
      </div>
      {changes.data && revision === null && (
        <p className="commit-chooser__note">
          This Station is too old to commit chosen files. Update it, or commit
          from a terminal.
        </p>
      )}
      {changes.isError && (
        <p className="branch-toolbar__error" role="alert">
          {describeStationFailure(changes.error).body}
        </p>
      )}
      {commit.error ? (
        <p className="branch-toolbar__error" role="alert">
          {refusal(commit.error)}
        </p>
      ) : (
        missing &&
        !commit.isPending &&
        (message.trim() || chosen.length === 0) && (
          <p className="commit-chooser__note">{missing}</p>
        )
      )}
      {hooked.length > 0 && (
        <p className="commit-chooser__note" role="status">
          {`Committed. A Git hook also changed ${hooked.join(', ')}.`}
        </p>
      )}
    </section>
  );
}
