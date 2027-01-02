import {
  type ChatReviewResult,
  type ConversationReviewItem,
  canQuoteConversations,
  changeReviewedConversation,
  listConversationReviewPage,
  readConversation,
  reviewConversationWork,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { Field, Input } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useUiLabels } from '../../i18n/UiMessages';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import { Dialog } from '../Dialog';
import { AttachedNotice, Empty, ErrorState, SkeletonList } from '../state';
import {
  currentConversation,
  draftTarget,
  draftText,
  excerpts,
  localHold,
  selectionLimit,
} from './review-chats';
import { useConversationWorkState } from './useConversationWorkState';
import './ReviewChats.css';

type Props = { activeChatSessionId: string | null; onClose(): void };
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;
type Outcome = { id: string; note: string; undoAt?: string };

export function ReviewChats(props: Props) {
  const scope = useHostRequestAuthorityScope();
  const work = useConversationWorkState();
  if (
    !scope ||
    !work.canReview ||
    work.scopeKey !== JSON.stringify([scope.apiBase, scope.authorityKey])
  )
    return null;
  return <PersonalReview key={work.scopeKey} {...props} scope={scope} />;
}

function PersonalReview({
  scope,
  activeChatSessionId: session,
  onClose,
}: Props & { scope: Scope }) {
  const work = useConversationWorkState();
  const text = useUiLabels();
  const [step, show] = useState<
    'select' | 'draft' | 'checks' | 'confirm' | 'result' | 'added'
  >('select');
  const [pages, move] = useState<string[]>([]);
  const cursor = pages.at(-1);
  const page = useQuery({
    queryKey: ['personal-chat-review', work.scopeKey, cursor],
    queryFn: ({ signal }) =>
      listConversationReviewPage(
        scope.apiBase,
        { cursor, limit: 40 },
        { requestScope: scope, signal },
      ),
    gcTime: 0,
    retry: false,
    enabled: step === 'select',
  });
  const [filter, search] = useState('');
  const [rows, select] = useState<ConversationReviewItem[]>([]);
  const [review, setReview] = useState<ChatReviewResult[]>([]);
  const [results, report] = useState<Outcome[]>([]);
  const [available, setAvailable] = useState(new Map<string, string[]>());
  const [included, include] = useState(new Map<string, string[]>());
  const [target, capture] = useState<ReturnType<typeof draftTarget>>(null);
  const [checks, change] = useState(() => ({
    currentChat: currentConversation(session),
    requireWorktree: false,
    requirePullRequest: false,
  }));
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const current = () =>
    scope.isCurrent() && currentConversation(session) === checks.currentChat;
  const visible = page.data?.items.filter(
    (row) =>
      row.id !== checks.currentChat &&
      !Object.hasOwn(work.settled, row.id) &&
      (row.title + ' ' + (row.projectSlug || text('No project')))
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
  );
  const draft = draftText(rows, included);
  const count = review.filter((row) => 'revision' in row).length;
  const title = (id: string) => {
    const row = rows.find((item) => item.id === id);
    return (
      (row?.title || text('Untitled chat')) +
      ' · ' +
      (row?.projectSlug || text('No project'))
    );
  };

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return;
    if (!current()) {
      warn(text('The chat changed. Close and reopen the review.'));
      return;
    }
    pending.current = new AbortController();
    const { signal } = pending.current;
    wait(true);
    warn('');
    try {
      await action(signal);
    } catch {
      if (!signal.aborted) warn(text("Couldn't load this review. Try again."));
    } finally {
      pending.current = null;
      wait(false);
    }
  }

  async function allowQuote(signal: AbortSignal, ids: string[]) {
    if (
      !checks.currentChat ||
      !(await canQuoteConversations(scope.apiBase, ids, checks.currentChat, {
        signal,
        requestScope: scope,
      }))
    ) {
      warn(
        text(
          'Choose private chats on this Station, including the chat receiving your draft.',
        ),
      );
      return false;
    }
    return !signal.aborted && current();
  }

  async function check(signal: AbortSignal) {
    const data = await reviewConversationWork(
      scope.apiBase,
      rows.map((r) => r.id),
      checks,
      { signal, requestScope: scope },
    );
    if (signal.aborted || !current()) return;
    setReview(
      rows.map(({ id }) =>
        localHold(id)
          ? {
              id,
              reason: text(
                'There is unfinished work or a draft on this device.',
              ),
            }
          : (data.find((row) => row.id === id) ?? {
              id,
              reason: text('Station could not verify this chat.'),
            }),
      ),
    );
    show('confirm');
  }

  async function apply(signal: AbortSignal, undo: boolean) {
    const outcomes: Outcome[] = [];
    for (const row of review) {
      const { id } = row;
      if (signal.aborted || !current()) break;
      const previous = results.find((item) => item.id === id);
      if (undo && !previous?.undoAt) {
        outcomes.push(
          previous ?? { id, note: text('No confirmed change to undo.') },
        );
        continue;
      }
      if ('reason' in row) {
        outcomes.push({ id, note: row.reason });
        continue;
      }
      if (!undo && localHold(id)) {
        outcomes.push({ id, note: text('Left open because work changed.') });
        continue;
      }
      try {
        const at = await changeReviewedConversation(
          scope.apiBase,
          id,
          previous?.undoAt
            ? { settled: false, undoAt: previous.undoAt }
            : { settled: true, review: checks, revision: row.revision },
          { signal, requestScope: scope },
        );
        outcomes.push(
          undo
            ? { id, note: text('Reopened') }
            : { id, note: text('Marked done'), undoAt: at },
        );
      } catch (error) {
        outcomes.push({
          id,
          note:
            error instanceof StationHttpError &&
            [403, 404, 409].includes(error.status)
              ? text('Skipped. Access or chat status changed.')
              : text('Change unconfirmed. Check this chat in your Inbox.'),
        });
      }
    }
    if (scope.isCurrent()) void work.query.refetch();
    if (!signal.aborted) {
      for (const row of review.slice(outcomes.length))
        outcomes.push({
          id: row.id,
          note: text('Skipped because the active chat changed.'),
        });
      report(outcomes);
      show('result');
    }
  }

  function back() {
    warn('');
    show(step === 'confirm' ? 'checks' : 'select');
  }

  return (
    <Dialog
      title={
        step === 'confirm'
          ? 'Mark these chats done?'
          : step === 'draft'
            ? 'Preview for your draft'
            : 'Review chats'
      }
      closeLabel="Close review"
      dismissible={!busy}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          {step === 'select' ? (
            <>
              <Button
                disabled={!rows.length}
                onClick={() => {
                  capture(draftTarget(session));
                  show('draft');
                }}
              >
                Preview text
              </Button>
              <Button disabled={!rows.length} onClick={() => show('checks')}>
                Review cleanup
              </Button>
            </>
          ) : step === 'result' || step === 'added' ? (
            <>
              {results.some((row) => row.undoAt) && (
                <Button
                  disabled={busy}
                  onClick={() => void run((signal) => apply(signal, true))}
                >
                  Undo
                </Button>
              )}
              <Button disabled={busy} onClick={onClose}>
                Close
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} onClick={back}>
                Back
              </Button>
              {step === 'draft' && (
                <Button
                  disabled={busy || !target}
                  onClick={() =>
                    void run(async (signal) => {
                      if (
                        !(await allowQuote(
                          signal,
                          rows.map((row) => row.id),
                        ))
                      )
                        return;
                      if (!target?.append(draft)) {
                        warn(
                          text(
                            'The draft changed. Go back to preview it again.',
                          ),
                        );
                        return;
                      }
                      show('added');
                    })
                  }
                >
                  Add to draft
                </Button>
              )}
              {step === 'checks' && (
                <Button disabled={busy} onClick={() => void run(check)}>
                  Check chats
                </Button>
              )}
              {step === 'confirm' && (
                <Button
                  disabled={busy || !count}
                  onClick={() => void run((signal) => apply(signal, false))}
                >
                  {`Mark ${count} done`}
                </Button>
              )}
            </>
          )}
        </>
      }
    >
      <div className="content-stack">
        {step === 'select' && (
          <>
            <p>
              Choose open chats across your projects. Your current chat stays
              open.
            </p>
            <Field label="Filter this page" htmlFor="chat-review-filter">
              <Input
                id="chat-review-filter"
                value={filter}
                onChange={(event) => search(event.target.value)}
              />
            </Field>
            <strong aria-live="polite">
              {`${rows.length} of ${selectionLimit} selected`}
            </strong>
            {page.isPending ? (
              <SkeletonList count={3} />
            ) : page.isError ? (
              <ErrorState
                title="Couldn't load chats"
                action={
                  <Button onClick={() => void page.refetch()}>Retry</Button>
                }
              />
            ) : (
              <>
                {!visible?.length && (
                  <Empty
                    label={
                      filter.trim()
                        ? 'Nothing on this page matches the filter'
                        : 'Nothing open to review on this page'
                    }
                  />
                )}
                <div>
                  {visible?.map((row) => {
                    const checked = rows.some((item) => item.id === row.id);
                    return (
                      <div key={row.id} className="review-chats__choice">
                        <Checkbox
                          checked={checked}
                          disabled={!checked && rows.length >= selectionLimit}
                          onChange={() =>
                            select(
                              checked
                                ? rows.filter((item) => item.id !== row.id)
                                : [...rows, row],
                            )
                          }
                        >
                          <span>
                            {row.title || text('Untitled chat')}
                            <span className="review-chats__detail">
                              {row.projectSlug || text('No project')} ·{' '}
                              {new Date(row.updatedAt).toLocaleString()}
                            </span>
                          </span>
                        </Checkbox>
                      </div>
                    );
                  })}
                </div>
                {page.data.hasMore &&
                  (page.data.nextCursor ? (
                    <Button
                      onClick={() => move([...pages, page.data.nextCursor!])}
                    >
                      Next page
                    </Button>
                  ) : (
                    <p>More chats may be missing.</p>
                  ))}
              </>
            )}
            {!!pages.length && (
              <Button onClick={() => move(pages.slice(0, -1))}>
                Previous page
              </Button>
            )}
          </>
        )}
        {step === 'draft' && (
          <>
            <p>
              Only the text below goes into your current draft. You decide when
              to send it.
            </p>
            {!target && (
              <p>
                Open a chat on this Station first to add this text to a draft.
              </p>
            )}
            <div className="review-chats__preview">{draft}</div>
            {rows.map(({ id }) => (
              <div key={id}>
                {available.has(id) ? (
                  <>
                    <strong>{title(id)}</strong>
                    <span className="review-chats__detail">
                      Choose up to two excerpts.
                    </span>
                    {!available.get(id)?.length && (
                      <p>Nothing recent to include.</p>
                    )}
                    {available.get(id)?.map((line, index) => {
                      const selected = included.get(id) ?? [];
                      return (
                        <div className="review-chats__choice" key={index}>
                          <Checkbox
                            disabled={
                              busy ||
                              (!selected.includes(line) && selected.length >= 2)
                            }
                            checked={selected.includes(line)}
                            onChange={() =>
                              include(
                                new Map(included).set(
                                  id,
                                  selected.includes(line)
                                    ? selected.filter((item) => item !== line)
                                    : [...selected, line],
                                ),
                              )
                            }
                          >
                            {line}
                          </Checkbox>
                        </div>
                      );
                    })}
                  </>
                ) : (
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(async (signal) => {
                        if (target && !(await allowQuote(signal, [id]))) return;
                        const body = await readConversation(
                          scope.apiBase,
                          id,
                          { from: 'end', limit: 6 },
                          { signal, requestScope: scope },
                        );
                        if (body.conversationId !== id)
                          throw new Error('Wrong chat');
                        if (current() && !signal.aborted)
                          setAvailable(
                            new Map(available).set(id, excerpts(body.messages)),
                          );
                      })
                    }
                  >
                    {`Choose excerpts · ${title(id)}`}
                  </Button>
                )}
              </div>
            ))}
          </>
        )}
        {step === 'checks' && (
          <>
            <p>
              Station checks recorded pull requests and worktrees and skips
              unfinished work. Choose which records must be present.
            </p>
            <div className="review-chats__choice">
              <Checkbox
                checked={checks.requirePullRequest}
                onChange={(requirePullRequest) =>
                  change({ ...checks, requirePullRequest })
                }
              >
                Require a merged pull request
              </Checkbox>
            </div>
            <div className="review-chats__choice">
              <Checkbox
                checked={checks.requireWorktree}
                onChange={(requireWorktree) =>
                  change({ ...checks, requireWorktree })
                }
              >
                Require a removed worktree and branch
              </Checkbox>
            </div>
          </>
        )}
        {step === 'confirm' && (
          <>
            <p>Only your Inbox changes. Skipped chats stay as they are.</p>
            {review.map((row) => (
              <div key={row.id}>
                {title(row.id)}
                <span className="review-chats__detail">
                  {'reason' in row
                    ? text`Skipped · ${row.reason}`
                    : [
                        text('Ready'),
                        row.merged && text`${row.merged} merged`,
                        row.removed && text`${row.removed} removed`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                </span>
              </div>
            ))}
          </>
        )}
        {step === 'result' &&
          results.map((row) => (
            <div key={row.id}>
              {title(row.id)}
              <span className="review-chats__detail">{row.note}</span>
            </div>
          ))}
        {step === 'added' && (
          <p>Added to your draft. Review it in the chat before sending.</p>
        )}
        <AttachedNotice
          notice={
            error
              ? { tone: 'warning', text: error, onDismiss: () => warn('') }
              : busy
                ? {
                    tone: 'info',
                    text:
                      step === 'draft'
                        ? text('Loading excerpts…')
                        : step === 'checks'
                          ? text('Checking chats…')
                          : text('Updating your Inbox…'),
                  }
                : null
          }
        />
      </div>
    </Dialog>
  );
}
