import { useTrackChanges } from '@kontourai/station-sdk/track-changes';
import { useId, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import '../git-install/GitInstall.css';
import { AttachedNotice } from '../state/AttachedNotice';
import './TrackChangesCard.css';

interface StaysOut {
  leavesOut?: readonly string[] | undefined;
  leavesOutMore?: number | undefined;
}
const count = ({ leavesOut = [], leavesOutMore = 0 }: StaysOut) =>
  leavesOut.length + leavesOutMore;
const andMore = (more: number) =>
  more > 0 ? ` and ${more.toLocaleString()} more` : '';

/** Every name Station sent, in a box of its own when they are many. */
export function Names({ leavesOut = [], leavesOutMore = 0 }: StaysOut) {
  return (
    <span className="track-changes__names">
      {leavesOut.map((path, at) => (
        <span key={path}>
          {at > 0 ? ', ' : ''}
          <code>{path}</code>
        </span>
      ))}
      {andMore(leavesOutMore)}
    </span>
  );
}

/** What stays out: three names, and the rest as a number. */
export function LeavesOut(staysOut: StaysOut) {
  const all = count(staysOut);
  return all === 0 ? null : (
    <p className="git-install__line">
      Leaves out <strong>{staysOut.leavesOut?.slice(0, 3).join(', ')}</strong>
      {andMore(all - 3)}
    </p>
  );
}

/** Where the history is, which is all that can be promised of it. */
export const WHERE_IT_IS =
  'The history is kept in this folder. If the folder is synced or shared, so is the history.';

/**
 * In place of "No changes" while the first snapshot is all there is: what
 * comes, what stayed out, and the way back.
 */
export function TrackedFolder({
  projectSlug,
  workingDir,
}: {
  projectSlug: string;
  workingDir: string;
}) {
  const scope = useHostRequestAuthorityScope();
  return (
    <>
      <p className="git-install__line">
        Tracked from now on. What your agents change appears here.
      </p>
      {scope ? (
        <StayedOut
          scope={scope}
          projectSlug={projectSlug}
          workingDir={workingDir}
        />
      ) : null}
    </>
  );
}

function StayedOut({
  scope,
  projectSlug,
  workingDir,
}: {
  scope: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  projectSlug: string;
  workingDir: string;
}) {
  const { offer, undo } = useTrackChanges(projectSlug, workingDir, scope);
  const { data } = offer;
  const [open, setOpen] = useState(false);
  const id = useId();
  if (data?.state !== 'none' || !data.undo) return null;
  const answer = undo.data?.state;
  return (
    <>
      <LeavesOut {...data} />
      <DisclosureToggle
        className="git-install__toggle"
        expanded={open}
        onToggle={() => setOpen((value) => !value)}
        controls={id}
      >
        What was saved, and how to undo it
      </DisclosureToggle>
      {open ? (
        <div id={id} className="track-changes__steps">
          <p className="git-install__line">
            Station saved the files here as “Starting point”
            {count(data) > 0 ? (
              <>
                , except <Names {...data} />
              </>
            ) : null}
            . A password in an ordinary file was saved too.
          </p>
          <p className="git-install__line">{WHERE_IT_IS}</p>
          <p className="git-install__line">
            To stop tracking, Station moves the history to a folder called{' '}
            <code>.station-history</code> and the date. Your files stay as they
            are.
          </p>
          <div className="git-install__actions">
            <Button pending={undo.isPending} onClick={() => undo.mutate()}>
              Stop tracking
            </Button>
          </div>
          <AttachedNotice
            className="git-install__notice"
            notice={
              undo.isPending
                ? null
                : answer === 'busy'
                  ? {
                      tone: 'info',
                      text: 'An agent is working in this folder',
                      detail: 'Try again when it has finished.',
                    }
                  : undo.error || answer === 'not-possible'
                    ? {
                        tone: 'danger',
                        text: 'Tracking wasn’t stopped',
                        detail: 'Nothing has changed. Try again.',
                      }
                    : null
            }
          />
        </div>
      ) : null}
    </>
  );
}
