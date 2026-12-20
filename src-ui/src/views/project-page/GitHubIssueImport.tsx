import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  type WorkItemObservation,
  workItemRefFromGitHubIssueUrl,
  workItemRefKey,
} from '@kontourai/station-contracts/work-item-provider';
import { useWorkItemsQuery } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import { useEffect, useRef, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import {
  ArrowLeftGlyph,
  ExternalLinkGlyph,
  MessageGlyph,
  PlusGlyph,
  SearchGlyph,
} from '../../components/icons/Glyph';
import {
  TrackerBrand,
  trackerFromUrl,
} from '../../components/icons/TrackerBrand';
import { LazyTaskMarkdown } from '../../components/LazyTaskMarkdown';
import { StatusChip } from '../../components/StatusChip';
import {
  describeReadFailure,
  Empty,
  ErrorState,
  SkeletonList,
} from '../../components/state';
import { Tag } from '../../components/Tag';
import { requestTaskShaping } from '../../lib/task-shaping';
import { IssueReference } from './IssueReference';
import { useIssueRefinement } from './IssueRefinement';
import { IssueSearches } from './IssueSearches';
import './GitHubIssueImport.css';

function otherTrackerLink(value: string) {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      url.hostname !== 'github.com' &&
      !url.hostname.endsWith('.github.com') &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password &&
      url.pathname !== '/'
    )
      return url.href;
  } catch {
    /* Ordinary GitHub search. */
  }
  return undefined;
}

export function GitHubIssueImport({
  projectSlug,
  namespace,
  tasks,
  pending,
  error,
  onClose,
  onImport,
  onOpen,
}: {
  namespace: string | null;
  projectSlug: string;
  tasks: readonly TaskRecord[];
  pending: boolean;
  error: string;
  onClose: () => void;
  onImport: (item: WorkItemObservation) => void;
  onOpen: (id: string) => void;
}) {
  const [text, setText] = useState('');
  const [search, setSearch] = useState({ query: '', page: 1 });
  const [attempt, setAttempt] = useState<string>();
  const [manual, setManual] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const {
    editor: refinement,
    buildIssueDraft,
    reset,
  } = useIssueRefinement(namespace, projectSlug);
  const field = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [invalidLink, setInvalidLink] = useState(false);
  const query = useWorkItemsQuery(
    projectSlug,
    {
      enabled: !manual,
      retry: false,
      refetchOnMount: 'always',
      cancelWhenInactive: true,
      gcTime: 0,
    },
    search,
  );
  const data = query.error ? undefined : query.data?.githubIssues;
  const issue = data?.items.find((item) => item.workItemRef === selected);
  const linked = (ref: string) =>
    tasks.find(
      (task) =>
        task.workItemRef &&
        task.status !== 'done' &&
        task.status !== 'canceled' &&
        workItemRefKey(task.workItemRef) === ref,
    );
  const existing = issue && linked(issue.workItemRef);
  const reviewing = !!(manual || issue);
  useEffect(() => {
    (reviewing ? back : field).current?.focus();
  }, [reviewing]);
  function find(value: string, page = 1) {
    const trimmed = value.trim();
    const link = otherTrackerLink(trimmed);
    if (
      !link &&
      /:\/\//.test(trimmed) &&
      !workItemRefFromGitHubIssueUrl(trimmed)
    ) {
      setInvalidLink(true);
      return;
    }
    setInvalidLink(false);
    if (link) {
      setManual(link);
      return;
    }
    setText(value);
    setSelected(undefined);
    if (value.trim() === search.query && page === search.page)
      void query.refetch();
    else setSearch({ query: value.trim(), page });
  }
  function shape(item: { url: string }) {
    onClose();
    requestTaskShaping({
      projectSlug,
      initialPrompt: buildIssueDraft(item.url),
    });
  }

  const vendor = manual ? trackerFromUrl(manual) : 'GitHub';
  return (
    <Dialog
      title={
        manual ? 'Review tracker link' : issue ? 'Review issue' : 'Import issue'
      }
      subtitle={
        <>
          {vendor && (
            <>
              <TrackerBrand name={vendor} /> ·{' '}
            </>
          )}
          {manual ? 'Link only' : (data?.repository ?? projectSlug)}
        </>
      }
      size="lg"
      closeLabel={pending ? undefined : 'Close issue import'}
      onClose={onClose}
      dismissible={!pending}
      initialFocusRef={field}
      footer={
        manual ? (
          <Button variant="primary" onClick={() => shape({ url: manual })}>
            <MessageGlyph /> Discuss in chat
          </Button>
        ) : issue ? (
          <ActionRow
            className="issue-import__actions"
            overflowLabel="Issue actions"
            primary={
              existing ? (
                <Button variant="primary" onClick={() => onOpen(existing.id)}>
                  Open Task
                </Button>
              ) : (
                <Button
                  variant="primary"
                  pending={pending}
                  pendingLabel="Adding…"
                  onClick={() => {
                    setAttempt(issue.workItemRef);
                    onImport(issue);
                  }}
                >
                  <PlusGlyph /> Add to backlog
                </Button>
              )
            }
            secondary={
              !existing && (
                <Button disabled={pending} onClick={() => shape(issue)}>
                  <MessageGlyph /> Discuss in chat
                </Button>
              )
            }
          />
        ) : undefined
      }
    >
      <div className="issue-import content-stack">
        {manual ? (
          <>
            <Button
              className="issue-import__back"
              ref={back}
              variant="ghost"
              onClick={() => {
                reset();
                setManual(undefined);
              }}
            >
              <ArrowLeftGlyph /> Back to search
            </Button>
            <strong>{manual}</strong>
            <p>Link only. Add the issue details before sending your draft.</p>
            {refinement}
            <IssueReference tasks={tasks} url={manual} onOpen={onOpen} />
          </>
        ) : issue ? (
          <>
            <Button
              className="issue-import__back"
              ref={back}
              variant="ghost"
              disabled={pending}
              onClick={() => {
                reset();
                setAttempt(undefined);
                setSelected(undefined);
              }}
            >
              <ArrowLeftGlyph /> All results
            </Button>
            <div className="issue-import__heading">
              <div className="issue-import__labels">
                <a href={issue.url} target="_blank" rel="noreferrer">
                  #{issue.workItemRef.split('#')[1]} <ExternalLinkGlyph />
                </a>
                {issue.labels.map((label) => (
                  <Tag key={label}>{label}</Tag>
                ))}
              </div>
              <h3>{issue.title}</h3>
            </div>
            <section
              className="issue-import__body"
              aria-label="Issue description"
            >
              {issue.body ? (
                <LazyTaskMarkdown>{issue.body}</LazyTaskMarkdown>
              ) : (
                'No description.'
              )}
            </section>
            {existing ? <p>Already linked to {existing.title}</p> : refinement}
            {!pending && (
              <IssueReference
                key={issue.url}
                tasks={tasks.filter((task) => task.id !== existing?.id)}
                url={issue.url}
                onOpen={onOpen}
              />
            )}
            {error && attempt === issue.workItemRef && (
              <ErrorState
                variant="compact"
                title="Couldn’t import issue"
                description={error}
              />
            )}
          </>
        ) : (
          <>
            <form
              aria-label="Find a GitHub issue"
              onSubmit={(event) => {
                event.preventDefault();
                find(text);
              }}
            >
              <input
                className="project-page__task-input"
                ref={field}
                type="search"
                value={text}
                aria-label="Search open issues"
                placeholder="Text, number or URL"
                aria-invalid={invalidLink}
                onChange={(event) => {
                  setInvalidLink(false);
                  setText(event.target.value);
                }}
              />
              <Button
                type="submit"
                pending={query.isFetching && text.trim() === search.query}
                pendingLabel="Searching…"
              >
                {otherTrackerLink(text) ? (
                  'Review link'
                ) : (
                  <>
                    <SearchGlyph /> Search
                  </>
                )}
              </Button>
            </form>
            {invalidLink && (
              <ErrorState
                variant="compact"
                title="Use a plain HTTPS issue link"
                description="Remove credentials, query parameters and fragments."
              />
            )}
            <div className="issue-import__filters">
              <Select
                aria-label="Issue filter"
                value={search.query}
                onChange={(event) => find(event.target.value)}
              >
                <option value="">Open issues</option>
                <option value="assignee:@me">Assigned to me</option>
                <option value="label:bug">Bugs</option>
                {!['', 'assignee:@me', 'label:bug'].includes(search.query) && (
                  <option value={search.query}>Custom</option>
                )}
              </Select>
              {namespace && data && (
                <IssueSearches
                  key={data.repository}
                  scope={JSON.stringify([
                    namespace,
                    projectSlug,
                    data.repository,
                  ])}
                  query={search.query}
                  onSelect={find}
                />
              )}
            </div>
            <p className="issue-import__hint">
              Paste a link from <TrackerBrand name="Linear" />,{' '}
              <TrackerBrand name="Jira" /> or another tracker.
            </p>
            {query.isLoading ? (
              <SkeletonList count={4} label="Loading GitHub issues" />
            ) : !data ? (
              <ErrorState
                title="Couldn't load issues"
                variant="compact"
                description={
                  query.error
                    ? describeReadFailure(query.error)
                    : 'Update this Station to import GitHub issues.'
                }
                onRetry={() => void query.refetch()}
                retrying={query.isFetching}
              />
            ) : (
              <>
                {data.partial && (
                  <p role="status">
                    GitHub returned partial results. Narrow the search to see
                    more.
                  </p>
                )}
                {!data.items.length && (
                  <Empty
                    variant="compact"
                    label="Try a different search for open issues."
                  />
                )}
                <ul>
                  {data.items.map((item) => (
                    <li key={item.workItemRef}>
                      <Button
                        className="issue-import__row"
                        variant="ghost"
                        onClick={() => setSelected(item.workItemRef)}
                      >
                        <span>#{item.workItemRef.split('#')[1]}</span>
                        <strong>{item.title}</strong>
                        {linked(item.workItemRef) ? (
                          <StatusChip tone="active">Linked</StatusChip>
                        ) : (
                          item.labels[0] && (
                            <Tag>
                              {item.labels.find((label) =>
                                /^P[0-3]$/.test(label),
                              ) ?? item.labels[0]}
                            </Tag>
                          )
                        )}
                      </Button>
                    </li>
                  ))}
                </ul>
                {(data.hasMore || search.page > 1) && (
                  <nav aria-label="Issue pages">
                    <Button
                      disabled={search.page === 1}
                      onClick={() => find(search.query, search.page - 1)}
                    >
                      Previous
                    </Button>
                    <span>Page {search.page}</span>
                    <Button
                      disabled={!data.hasMore}
                      onClick={() => find(search.query, search.page + 1)}
                    >
                      Next
                    </Button>
                  </nav>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
