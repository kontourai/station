import {
  type ConversationPullRequestLinkObservation,
  type PullRequestLinkIdentity,
  type PullRequestListWording,
  pullRequestListWording,
  pullRequestWording,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  PullRequestReference,
  PullRequestReferences,
} from '@kontourai/station-contracts/pull-request-provider';
import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  getConversationPullRequestLinks,
  getPullRequestReferences,
  type PullRequestReferenceQuery,
} from '@kontourai/station-sdk/conversation-pull-request-links';
import { useQuery } from '@tanstack/react-query';
import {
  type MutableRefObject,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type AutocompleteKeyboardController,
  rankSearchResults,
  scrollOptionIntoView,
} from '../AutocompleteSelector';
import { ComposerAnchoredPopup } from '../ComposerAnchoredPopup';

/** The chat a `#` menu lists pull requests for, bound to its Station. */
export interface PullRequestReferenceTarget {
  projectSlug: string;
  /** The chat's Session: its worktree can be a different checkout. */
  sessionId?: string;
  conversationId: string;
  requestScope: {
    apiBase: string;
    authorityKey: string;
    isCurrent: () => boolean;
  };
}

export interface PullRequestReferenceChoice {
  reference: PullRequestReference;
  /** Already linked to this chat, so there is nothing to offer. */
  linked: boolean;
}

/** Rows the menu shows at most. */
const PULL_REQUEST_MENU_LIMIT = 12;
/** A server search or number lookup waits this long after the last keystroke. */
const PULL_REQUEST_QUERY_DEBOUNCE_MS = 180;
const MIN_SEARCH_LENGTH = 2;

const pullRequestIdentityKey = (identity: PullRequestLinkIdentity) =>
  JSON.stringify([
    identity.provider,
    identity.host.toLowerCase(),
    identity.repository.owner.toLowerCase(),
    identity.repository.name.toLowerCase(),
    identity.ref,
  ]);

/** The same cache entry the pull requests pane and Details read. */
export const conversationPullRequestLinksQueryKey = (
  target: PullRequestReferenceTarget,
) => [
  'conversation-pull-request-links',
  target.requestScope.apiBase,
  target.requestScope.authorityKey,
  target.conversationId,
];

const referencesQueryKey = (
  target: PullRequestReferenceTarget,
  ...parts: string[]
) => [
  'pull-request-references',
  target.requestScope.apiBase,
  target.requestScope.authorityKey,
  target.projectSlug,
  target.sessionId ?? '',
  ...parts,
];

function linkedReference(
  link: ConversationPullRequestLinkObservation,
): PullRequestReference {
  const current = link.status.state === 'current' ? link.status : undefined;
  return {
    provider: link.provider,
    host: link.host,
    repository: link.repository,
    ref: link.ref,
    title: current?.title ?? '',
    state: current?.pullRequestState ?? '',
    url: current?.url && /^https?:\/\//iu.test(current.url) ? current.url : '',
    ...(current?.isDraft ? { draft: true } : {}),
  };
}

const rank = (items: readonly PullRequestReference[], query: string) =>
  rankSearchResults(items, query, (item) => [
    { text: item.title, kind: 'name' },
    { text: item.ref, kind: 'alias', fuzzy: false },
    { text: item.author, kind: 'description' },
  ]);

function unavailableMessage(
  references: Extract<PullRequestReferences, { available: false }>,
) {
  if (references.cause === 'no-remote')
    return "This chat's project has no repository remote.";
  if (
    references.cause === 'no-provider' ||
    references.cause === 'unsupported-forge'
  )
    return 'Station has no pull request provider for this repository.';
  return references.reason;
}

function failureMessage(
  error: unknown,
  list: Pick<PullRequestListWording, 'heading' | 'plural'>,
) {
  if (
    error instanceof StationHttpError &&
    error.code === 'feature_preview_disabled'
  )
    return 'Turn on the pull request references preview in Settings.';
  if (error instanceof StationHttpError && error.status === 404)
    return `This Station cannot list ${list.plural}. Update Station to use # references.`;
  return `${list.heading} unavailable. Close the menu and type # to try again.`;
}

function stateLabel(reference: PullRequestReference) {
  if (reference.draft) return 'Draft';
  if (reference.state === 'OPEN') return 'Open';
  if (reference.state === 'MERGED') return 'Merged';
  if (reference.state === 'CLOSED') return 'Closed';
  return reference.state;
}

/**
 * The composer's `#` menu: this chat's linked pull requests first, then the
 * repository's recent ones, each group ranked by the shared composer search.
 * Typing a number looks it up when neither list has it; other text searches
 * the forge. Both wait for a pause in typing.
 */
export function PullRequestReferenceMenu({
  target,
  query,
  listboxId,
  keyboardController,
  onActiveDescendantChange,
  onSelect,
  anchorRef,
}: {
  target: PullRequestReferenceTarget;
  query: string;
  listboxId: string;
  keyboardController: MutableRefObject<AutocompleteKeyboardController | null>;
  onActiveDescendantChange: (id: string | undefined) => void;
  onSelect: (choice: PullRequestReferenceChoice) => void;
  anchorRef?: RefObject<HTMLElement | null>;
}) {
  const scope = target.requestScope;
  const panelRef = useRef<HTMLDivElement>(null);
  const [debouncedQuery, setDebouncedQuery] = useState(query.trim());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  useEffect(() => {
    setSelectedKey(null);
    const timer = setTimeout(
      () => setDebouncedQuery(query.trim()),
      PULL_REQUEST_QUERY_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [query]);

  const read =
    (parts: Omit<PullRequestReferenceQuery, 'project' | 'thread'>) =>
    ({ signal }: { signal: AbortSignal }) =>
      getPullRequestReferences(
        scope.apiBase,
        {
          project: target.projectSlug,
          ...(target.sessionId ? { thread: target.sessionId } : {}),
          ...parts,
        },
        { signal, requestScope: scope },
      );
  const links = useQuery({
    queryKey: conversationPullRequestLinksQueryKey(target),
    queryFn: ({ signal }) =>
      getConversationPullRequestLinks(scope.apiBase, target.conversationId, {
        signal,
        requestScope: scope,
      }),
    enabled: scope.isCurrent(),
    retry: false,
    staleTime: 30_000,
  });
  const recent = useQuery({
    queryKey: referencesQueryKey(target, 'recent'),
    queryFn: read({}),
    enabled: scope.isCurrent(),
    retry: false,
    staleTime: 30_000,
  });

  const linked = useMemo(
    () => (links.data?.links ?? []).map(linkedReference),
    [links.data],
  );
  const linkedKeys = useMemo(
    () => new Set(linked.map(pullRequestIdentityKey)),
    [linked],
  );
  const repository = recent.data?.available ? recent.data : undefined;
  const numeric = /^[1-9]\d{0,9}$/u.test(debouncedQuery)
    ? debouncedQuery
    : undefined;
  const listedNumber =
    numeric !== undefined &&
    [...linked, ...(repository?.pullRequests ?? [])].some(
      (item) => item.ref === numeric,
    );
  const exact = useQuery({
    queryKey: referencesQueryKey(target, 'ref', numeric ?? ''),
    queryFn: read({ ref: numeric }),
    enabled:
      scope.isCurrent() &&
      !!repository &&
      numeric !== undefined &&
      !listedNumber,
    retry: false,
    staleTime: 30_000,
  });
  const search =
    numeric === undefined && debouncedQuery.length >= MIN_SEARCH_LENGTH
      ? debouncedQuery
      : undefined;
  const searched = useQuery({
    queryKey: referencesQueryKey(target, 'search', search?.toLowerCase() ?? ''),
    queryFn: read({ search }),
    enabled: scope.isCurrent() && !!repository && search !== undefined,
    retry: false,
    staleTime: 30_000,
  });

  const items = useMemo((): PullRequestReferenceChoice[] => {
    const typed = query.trim();
    const seen = new Set(linkedKeys);
    const others: PullRequestReference[] = [];
    for (const list of [
      repository?.pullRequests,
      searched.data?.available ? searched.data.pullRequests : undefined,
      exact.data?.available ? exact.data.pullRequests : undefined,
    ])
      for (const item of list ?? []) {
        const key = pullRequestIdentityKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        others.push(item);
      }
    return [
      ...rank(linked, typed).map((reference) => ({ reference, linked: true })),
      ...rank(others, typed).map((reference) => ({ reference, linked: false })),
    ].slice(0, PULL_REQUEST_MENU_LIMIT);
  }, [query, linked, linkedKeys, repository, searched.data, exact.data]);

  const keyedIndex =
    selectedKey === null
      ? -1
      : items.findIndex(
          (item) => pullRequestIdentityKey(item.reference) === selectedKey,
        );
  const active = keyedIndex === -1 ? 0 : keyedIndex;
  const activeIndexRef = useRef(active);
  activeIndexRef.current = active;
  const activeOptionId = items.length
    ? `${listboxId}-option-${active}`
    : undefined;
  useEffect(() => {
    onActiveDescendantChange(activeOptionId);
  }, [activeOptionId, onActiveDescendantChange]);
  useEffect(() => {
    if (!activeOptionId) return;
    scrollOptionIntoView(
      panelRef.current,
      document.getElementById(activeOptionId),
    );
  }, [activeOptionId]);
  keyboardController.current = (key) => {
    if (key === 'Enter' || key === 'Tab') {
      const item = items[activeIndexRef.current];
      if (!item) return false;
      onSelect(item);
      return true;
    }
    if (items.length === 0) return true;
    const index = Math.max(
      0,
      Math.min(
        activeIndexRef.current + (key === 'ArrowDown' ? 1 : -1),
        items.length - 1,
      ),
    );
    activeIndexRef.current = index;
    setSelectedKey(pullRequestIdentityKey(items[index].reference));
    return true;
  };
  useEffect(
    () => () => {
      keyboardController.current = null;
      onActiveDescendantChange(undefined);
    },
    [keyboardController, onActiveDescendantChange],
  );

  const settling = debouncedQuery !== query.trim();
  const lookingUp =
    settling ||
    (exact.isFetching && !exact.data) ||
    (searched.isFetching && !searched.data);
  // The repository's own forge names the list ("Merge requests" on GitLab),
  // with the linked ones from other forges beside it.
  const list = pullRequestListWording([
    ...(repository ? [repository] : []),
    ...items.map(({ reference }) => reference),
  ]);
  const missing = numeric
    ? pullRequestWording({ provider: repository?.provider ?? '', ref: numeric })
    : undefined;
  let status: string | null = null;
  if (recent.isError) status = failureMessage(recent.error, list);
  else if (recent.data && !recent.data.available)
    status = unavailableMessage(recent.data);
  else if (recent.isLoading) status = `Finding ${list.plural}…`;
  else if (items.length === 0 && !lookingUp)
    status = missing
      ? `No ${missing.noun} ${missing.reference}`
      : `No matching ${list.plural}`;
  const foreignRepository = (item: PullRequestReference) =>
    !repository ||
    item.repository.owner.toLowerCase() !==
      repository.repository.owner.toLowerCase() ||
    item.repository.name.toLowerCase() !==
      repository.repository.name.toLowerCase();

  return (
    <ComposerAnchoredPopup
      composerAnchorRef={anchorRef}
      id={listboxId}
      panelRef={panelRef}
      className="file-mention-picker"
      role="listbox"
      label={list.heading}
      onPointerDown={(event) => event.preventDefault()}
    >
      {items.map((item, index) => {
        const reference = item.reference;
        const meta = [
          item.linked ? 'Linked to this chat' : null,
          foreignRepository(reference)
            ? `${reference.repository.owner}/${reference.repository.name}`
            : null,
          stateLabel(reference) || null,
          reference.author ?? null,
        ].filter(Boolean);
        return (
          <button
            key={pullRequestIdentityKey(reference)}
            id={`${listboxId}-option-${index}`}
            type="button"
            role="option"
            aria-selected={index === active}
            className="file-mention-picker__option"
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => onSelect(item)}
          >
            <span>
              {pullRequestWording(reference).reference}
              {reference.title ? ` ${reference.title}` : ''}
              {meta.length > 0 ? (
                <span className="pull-request-reference-menu__meta">
                  {' · '}
                  {meta.join(' · ')}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
      {lookingUp && !recent.isError && repository ? (
        <div className="file-mention-picker__status">
          {missing ? `Looking up ${missing.reference}…` : 'Searching…'}
        </div>
      ) : null}
      {status ? (
        <div className="file-mention-picker__status" role="status">
          {status}
        </div>
      ) : null}
    </ComposerAnchoredPopup>
  );
}
