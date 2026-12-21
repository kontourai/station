import type { TrackerWritePreview } from '@kontourai/station-contracts/task-write-back';
import { reviewTrackerWrite } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { TrackerBrand } from '../../components/icons/TrackerBrand';
import { LazyTaskMarkdown } from '../../components/LazyTaskMarkdown';
import { describeWriteFailure, ErrorState } from '../../components/state';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export function TrackerDelivery({
  taskId,
  taskCreatedAt,
  authority,
  refresh,
}: {
  taskId: string;
  taskCreatedAt: string;
  authority: NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
  refresh: () => void;
}) {
  const [comment, setComment] = useState('');
  const [preview, setPreview] = useState<TrackerWritePreview>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [action, setAction] = useState<
    'comment' | 'status' | 'task' | 'pull' | 'result'
  >('status');
  async function review(revision?: string) {
    setPending(true);
    setError('');
    setMessage('');
    try {
      const result = await reviewTrackerWrite(authority, taskId, {
        taskCreatedAt,
        action,
        comment: comment.trim(),
        revision,
      });
      if (!revision) setPreview(result);
      else {
        setMessage(
          result.blocked ? 'Recorded without sending.' : 'Update confirmed.',
        );
        setComment('');
      }
    } catch (e) {
      setError(describeWriteFailure(e, 'update the tracker'));
    } finally {
      if (revision) {
        setPreview(undefined);
        refresh();
      }
      setPending(false);
    }
  }

  return (
    <div className="content-stack task-write-back__review">
      {preview ? (
        <>
          <strong>
            <TrackerBrand name="GitHub" /> ·{' '}
            {preview.destination.replace(/^github:/, '')}
          </strong>
          <p>
            {preview.action} as {preview.actor}
          </p>
          {action === 'status' ? (
            <p className="task-write-back__preview">{preview.content}</p>
          ) : (
            <>
              <div className="task-write-back__preview">
                <LazyTaskMarkdown>{preview.content}</LazyTaskMarkdown>
              </div>
              <details>
                <summary>View source</summary>
                <pre className="task-write-back__preview">
                  {preview.content}
                </pre>
              </details>
            </>
          )}
          {preview.blocked && <p>{preview.blocked} Nothing will be sent.</p>}
          <div className="task-write-back__actions">
            <Button disabled={pending} onClick={() => setPreview(undefined)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              pending={pending}
              onClick={() => void review(preview.revision)}
            >
              {preview.blocked ? 'Record skipped update' : 'Send to GitHub'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <label htmlFor="github-task-action">
            <span>
              <TrackerBrand name="GitHub" /> update
            </span>
            <Select
              id="github-task-action"
              disabled={pending}
              value={action}
              onChange={(event) => {
                const value = event.target.value;
                if (
                  value === 'comment' ||
                  value === 'status' ||
                  value === 'task' ||
                  value === 'pull' ||
                  value === 'result'
                ) {
                  setAction(value);
                  setComment('');
                  setMessage('');
                  setError('');
                }
              }}
            >
              <option value="status">Task status label</option>
              <option value="comment">Comment</option>
              <option value="task">Task link</option>
              <option value="pull">Kept pull requests</option>
              <option value="result">Completed Task summary</option>
            </Select>
          </label>
          {action === 'comment' && (
            <label>
              Issue comment
              <textarea
                className="task-write-back__input"
                rows={4}
                maxLength={2000}
                value={comment}
                disabled={pending}
                onChange={(event) => setComment(event.target.value)}
              />
            </label>
          )}
          {action === 'task' && (
            <label>
              Team Station address
              <input
                type="url"
                className="task-write-back__input"
                placeholder="https://station.example.org"
                value={comment}
                disabled={pending}
                onChange={(event) => setComment(event.target.value)}
              />
            </label>
          )}
          <Button
            disabled={
              (action === 'comment' || action === 'task') && !comment.trim()
            }
            pending={pending}
            onClick={() => void review()}
          >
            Review GitHub update
          </Button>
        </>
      )}
      {message && <p role="status">{message}</p>}
      {error && (
        <ErrorState
          variant="compact"
          title="Update unavailable"
          description={error}
        />
      )}
    </div>
  );
}
