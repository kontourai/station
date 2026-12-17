import {
  TASK_STATUSES,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import type {
  TrackerAccount,
  TrackerCommand,
  TrackerKind,
  TrackerReply,
} from '@kontourai/station-contracts/work-item-provider';
import {
  mutateJson,
  readEnvelopeOrThrow,
  useQueryClient,
} from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { TrackerBrand } from '../../components/icons/TrackerBrand';
import { LazyTaskMarkdown } from '../../components/LazyTaskMarkdown';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { StationUiError } from '../../utils/StationUiError';
import { describeStationFailure } from '../../utils/stationFailure';
import './TrackerIssues.css';

const providers = { linear: 'Linear', jira: 'Jira' } as const;
type Props = {
  slug: string;
  taskId?: string;
  initial?: TrackerKind;
  onOpen?: (id: string) => void;
  onClose: () => void;
};
// Task controls group ready with todo and verification with review. Each
// tracker mapping needs its own name and its own destination state.
const mappings = TASK_STATUSES.filter(
  (status) => status !== 'triage' && status !== 'canceled',
).map((status) => ({
  status,
  label:
    status === 'ready'
      ? 'Ready'
      : status === 'verification'
        ? 'Verification'
        : taskStatusLabel(status),
}));

function Preferences({
  account,
  save,
}: {
  account: TrackerAccount;
  save: (
    options: Omit<
      Extract<TrackerCommand, { op: 'configure' }>,
      'provider' | 'op'
    >,
  ) => void;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const origin = String(form.get('origin') ?? '')
          .trim()
          .replace(/\/$/, '');
        save({
          account: account.account,
          comments: form.has('comments'),
          stationOrigin: origin || undefined,
          statuses: Object.fromEntries(
            mappings.flatMap(({ status }) => {
              const value = form.get(status);
              return value ? [[status, String(value)]] : [];
            }),
          ),
        });
      }}
    >
      <label>
        <input
          type="checkbox"
          name="comments"
          defaultChecked={account.comments}
        />{' '}
        Allow reviewed comments
      </label>
      <label>
        Station web address for Task links (optional)
        <input
          type="url"
          name="origin"
          placeholder="https://station.example.com"
          defaultValue={account.stationOrigin}
        />
      </label>
      <strong>Status mapping</strong>
      <p>Map both ends of a move. You’ll review each change on the Task.</p>
      <div className="tracker-issues__states">
        {mappings.map(({ status, label }) => (
          <label key={status} htmlFor={`tracker-state-${status}`}>
            {label}
            <Select
              id={`tracker-state-${status}`}
              name={status}
              defaultValue={account.statuses[status] ?? ''}
            >
              <option value="">Skip</option>
              {account.states.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </label>
        ))}
      </div>
      <Button type="submit" variant="primary">
        Save
      </Button>
    </form>
  );
}
export default function TrackerIssues({
  slug,
  taskId,
  initial,
  onOpen,
  onClose,
}: Props) {
  const scope = useHostRequestAuthorityScope();
  const client = useQueryClient();
  const [provider, setProvider] = useState<TrackerKind | undefined>(initial);
  const [data, setData] = useState<TrackerReply>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [configure, setConfigure] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [remove, setRemove] = useState(false);
  const account = data?.account;
  const issue = data?.issue;
  const linear = provider === 'linear';
  // Keep API tokens out of query keys, mutations, persistence and retries.
  async function run(command: TrackerCommand) {
    if (busy || !scope?.isCurrent()) return;
    setBusy(true);
    setError('');
    setNote('');
    setRemove(false);
    const post = async (body: TrackerCommand) => {
      const response = await mutateJson(
        `${scope!.apiBase}/api/projects/${encodeURIComponent(slug)}/work-items/tracker${['connect', 'configure', 'disconnect'].includes(body.op) ? '/account' : ''}`,
        'POST',
        { requestScope: scope! },
        body,
      );
      if (response.status === 404)
        throw new StationUiError(
          'Tracker access unavailable. Check the preview, device permissions and Station version.',
        );
      if (response.status === 400 || response.status === 422) {
        if (body.op === 'send')
          throw new StationUiError(
            'Check the issue and write history before trying again.',
          );
        if (body.op === 'configure')
          throw new StationUiError(
            'Use a different state for each mapping and an HTTPS address without a path.',
          );
        if (body.op === 'preview' || body.op === 'import' || body.op === 'task')
          throw new StationUiError(
            'Check the issue key and board, then review the latest issue again.',
          );
        throw new StationUiError(
          'Check the tracker account, board, permissions and host keyring.',
        );
      }
      const reply = await readEnvelopeOrThrow<TrackerReply>(response);
      if (!reply || !scope?.isCurrent()) throw Error('Station changed.');
      return reply;
    };
    try {
      let reply = await post(command);
      if (command.op === 'send') {
        setNote(reply.message ?? '');
        setData(undefined);
        void client.invalidateQueries({
          queryKey: [
            'task-write-back',
            scope.apiBase,
            scope.authorityKey,
            taskId,
          ],
        });
        reply = await post({
          provider: command.provider,
          op: 'task',
          taskId: command.taskId,
        });
      }
      setConfigure(false);
      setData(reply);
      if (reply.task && (reply.task.existing || reply.task.briefSaved))
        onOpen?.(reply.task.id);
    } catch (e) {
      if (scope.isCurrent()) setError(describeStationFailure(e).body);
      if (command.op === 'send') setData(undefined);
    } finally {
      setBusy(false);
    }
  }
  function load(kind: TrackerKind) {
    setProvider(kind);
    setQuery('');
    setSearch('');
    setData(undefined);
    setConfigure(false);
    void run(
      taskId
        ? { provider: kind, op: 'task', taskId }
        : { provider: kind, op: 'account' },
    );
  }
  const disconnect = provider && !taskId && (account || error) && (
    <Button
      variant="ghost"
      onClick={() =>
        remove ? void run({ provider, op: 'disconnect' }) : setRemove(true)
      }
    >
      {remove ? 'Confirm disconnect' : 'Disconnect'}
    </Button>
  );
  return (
    <Dialog
      title={taskId ? 'Linked issue' : 'Issue trackers'}
      subtitle={slug}
      size="lg"
      onClose={onClose}
      dismissible={!busy}
      closeLabel={busy ? undefined : 'Close trackers'}
    >
      <div className="tracker-issues">
        {!taskId && (
          <div className="tracker-issues__row">
            {(['jira', 'linear'] as const).map((p) => (
              <Button
                key={p}
                disabled={busy}
                aria-pressed={provider === p}
                onClick={() => load(p)}
              >
                <TrackerBrand name={providers[p]} />
              </Button>
            ))}
          </div>
        )}
        {busy && <SkeletonBlock count={1} label="Checking tracker" />}
        {error && (
          <ErrorState
            variant="compact"
            title="Tracker request failed"
            description={error}
          />
        )}
        {note && <p role="status">{note}</p>}
        {provider && (
          <fieldset disabled={busy}>
            {!data && !busy && (
              <div className="tracker-issues__row">
                <Button variant="primary" onClick={() => load(provider)}>
                  <TrackerBrand name={providers[provider]} />{' '}
                  {error ? 'Retry' : 'Check issue'}
                </Button>
                {disconnect}
              </div>
            )}
            {data && !account && !data.task && (
              <form
                key={provider}
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  const token = String(form.get('token'));
                  event.currentTarget.querySelector<HTMLInputElement>(
                    '[name=token]',
                  )!.value = '';
                  void run({
                    provider,
                    op: 'connect',
                    owner: String(form.get('owner')),
                    board: String(form.get('board')),
                    email: linear ? undefined : String(form.get('email')),
                    token,
                  });
                }}
              >
                <label>
                  {linear ? 'Workspace slug' : 'Jira site'}
                  <input
                    name="owner"
                    placeholder={linear ? 'acme' : 'acme.atlassian.net'}
                    required
                  />
                </label>
                <label>
                  {linear ? 'Team key' : 'Project key'}
                  <input name="board" placeholder="ENG" required />
                </label>
                {!linear && (
                  <label>
                    Atlassian email
                    <input name="email" type="email" required />
                  </label>
                )}
                <label>
                  {linear ? 'Personal API key' : 'API token'}
                  <input
                    name="token"
                    autoComplete="off"
                    type="password"
                    required
                  />
                </label>
                <p>Saved in this Station’s OS keyring. Starts read-only.</p>
                <div className="tracker-issues__row">
                  <Button type="submit" variant="primary">
                    Connect
                  </Button>
                  <a
                    href={
                      linear
                        ? 'https://linear.app/settings/api'
                        : 'https://id.atlassian.com/manage-profile/security/api-tokens'
                    }
                    target="_blank"
                    rel="noreferrer"
                  >
                    Get a key ↗
                  </a>
                  {disconnect}
                </div>
              </form>
            )}
            {account && (
              <>
                <div className="tracker-issues__row">
                  <TrackerBrand name={providers[provider]} />
                  <strong>
                    {account.owner} / {account.board}
                  </strong>
                  <span>{account.actor}</span>
                  {!taskId && (
                    <Button onClick={() => setConfigure(!configure)}>
                      {configure ? 'Back' : 'Settings'}
                    </Button>
                  )}
                </div>
                {configure ? (
                  <>
                    <Preferences
                      account={account}
                      save={(changes) =>
                        void run({ op: 'configure', provider, ...changes })
                      }
                    />
                    {disconnect}
                  </>
                ) : (
                  <>
                    {!taskId && !issue && (
                      <>
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            const value = query.trim();
                            if (
                              /^(https?:|jira:|linear:)|^[a-z][a-z\d_]*-\d+$/i.test(
                                value,
                              )
                            )
                              void run({
                                provider,
                                op: 'preview',
                                issue: /^[a-z\d_]+-\d+$/i.test(value)
                                  ? value.toUpperCase()
                                  : value,
                              });
                            else {
                              setSearch(value);
                              void run({
                                provider,
                                op: 'search',
                                query: value,
                              });
                            }
                          }}
                        >
                          <label>
                            Issue key, URL or title
                            <input
                              type="search"
                              value={query}
                              placeholder={`${account.board}-123`}
                              onChange={(e) => setQuery(e.target.value)}
                            />
                          </label>
                          <Button type="submit" variant="primary">
                            {query ? 'Find' : 'Browse'}
                          </Button>
                        </form>
                        {data.issues?.length === 0 && (
                          <Empty
                            variant="compact"
                            label="Nothing matched your search"
                            description="Try a different title or issue key."
                          />
                        )}
                        {data.issues?.map((item) => (
                          <Button
                            key={item.ref}
                            onClick={() =>
                              void run({
                                op: 'preview',
                                provider,
                                issue: item.ref,
                              })
                            }
                          >
                            {item.ref.split('/')[1]} · {item.title} ·{' '}
                            {item.status}
                          </Button>
                        ))}
                        {data.cursor && (
                          <Button
                            onClick={() =>
                              void run({
                                op: 'search',
                                provider,
                                query: search,
                                cursor: data.cursor,
                              })
                            }
                          >
                            Next page
                          </Button>
                        )}
                      </>
                    )}
                    {issue && data.review && (
                      <>
                        <h3>
                          <a href={issue.url} target="_blank" rel="noreferrer">
                            {issue.ref.split('/')[1]} · {issue.title}
                          </a>
                        </h3>
                        <p>{[issue.status, ...issue.assignees].join(' · ')}</p>
                        <div className="tracker-issues__text">
                          <LazyTaskMarkdown>{issue.body}</LazyTaskMarkdown>
                        </div>
                        {!taskId ? (
                          <>
                            <p>
                              Import into {slug}. No change will be sent.{' '}
                              {account.comments
                                ? 'Comments require review. '
                                : ''}
                              {Object.keys(account.statuses).length
                                ? 'Mapped moves require review. '
                                : ''}
                            </p>
                            <div className="tracker-issues__row">
                              <Button onClick={() => setData({ account })}>
                                Back
                              </Button>
                              <Button
                                variant="primary"
                                onClick={() =>
                                  void run({
                                    provider,
                                    op: 'import',
                                    issue: issue.ref,
                                    review: data.review!,
                                  })
                                }
                              >
                                Add Task
                              </Button>
                            </div>
                          </>
                        ) : (
                          <>
                            {data.statusReason && <p>{data.statusReason}</p>}
                            {!account.comments && (
                              <p>
                                Comments are off. Change permissions in Project
                                Tasks → Trackers.
                              </p>
                            )}
                            {data.actions?.map((a) => (
                              <section key={a.id}>
                                <strong>{a.label}</strong>
                                <div className="tracker-issues__text">
                                  {a.text}
                                </div>
                                {a.state === 'succeeded' ? (
                                  'Sent'
                                ) : a.state === 'pending' ? (
                                  'Check delivery on the issue'
                                ) : (
                                  <Button
                                    onClick={() =>
                                      void run({
                                        provider,
                                        op: 'send',
                                        taskId,
                                        action: a.id,
                                        review: data.review!,
                                      })
                                    }
                                  >
                                    {a.state === 'failed'
                                      ? 'Retry'
                                      : a.id === 'status'
                                        ? 'Move'
                                        : a.id === 'result'
                                          ? 'Accept and post'
                                          : 'Post'}
                                  </Button>
                                )}
                              </section>
                            ))}
                            <Button
                              variant="ghost"
                              onClick={() => load(provider)}
                            >
                              Refresh
                            </Button>
                          </>
                        )}
                      </>
                    )}
                  </>
                )}
              </>
            )}
            {data?.task && !data.task.existing && !data.task.briefSaved && (
              <>
                <ErrorState
                  variant="compact"
                  title="Task created without a brief"
                  description="Open the linked issue to read the description."
                />
                <Button onClick={() => onOpen?.(data.task!.id)}>
                  Open Task
                </Button>
              </>
            )}
          </fieldset>
        )}
      </div>
    </Dialog>
  );
}
