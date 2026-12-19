import {
  type KnowledgeStoreRoot,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import { useKnowledgeGraphQuery } from '@kontourai/station-sdk';
import type {
  ApiRequestScope,
  KnowledgeGraph,
  KnowledgeGraphNode,
} from '@kontourai/station-sdk/client';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/Button';
import {
  ArrowLeftGlyph,
  ArrowRightGlyph,
  DocumentGlyph,
  FolderGlyph,
  LinkGlyph,
} from '../components/icons/Glyph';
import { canAddPersonalNote } from '../components/KnowledgeSourceSearch';
import { PersonalRecordEditor } from '../components/PersonalRecordEditor';
import { ErrorState, Skeleton } from '../components/state';
import { plural } from '../utils/plural';
import './KnowledgeMap.css';

const pageSize = 5;
type Branch = {
  key: string;
  title: string;
  detail: string;
  incoming?: boolean;
  open: () => void;
};

/** Equal-height rows keep each curve attached at every font scale, without measuring the DOM. */
export function MapBranches({
  hub,
  branches,
  linked = false,
}: {
  hub: ReactNode;
  branches: Branch[];
  linked?: boolean;
}) {
  const [offset, setOffset] = useState(0);
  const start = offset < branches.length ? offset : 0;
  const page = branches.slice(start, start + pageSize);
  return (
    <>
      <div className="knowledge-map__tree" data-linked={linked}>
        <div className="knowledge-map__hub" aria-live="polite">
          {hub}
        </div>
        {!!page.length && (
          <>
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {page.map((branch, i) => (
                <path
                  key={branch.key}
                  d={`M0 50 C52 50 48 ${((i + 0.5) * 100) / page.length} 100 ${((i + 0.5) * 100) / page.length}`}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
            <div className="knowledge-map__branches">
              {page.map((item) => (
                <Button
                  key={item.key}
                  className="knowledge-map__branch"
                  onClick={item.open}
                  title={item.title}
                >
                  <strong>{item.title}</strong>
                  <span>
                    {linked &&
                      (item.incoming ? (
                        <ArrowLeftGlyph />
                      ) : (
                        <ArrowRightGlyph />
                      ))}{' '}
                    {item.detail}
                  </span>
                </Button>
              ))}
            </div>
          </>
        )}
      </div>
      {branches.length > pageSize && (
        <div className="knowledge-map__bar">
          <Button
            variant="ghost"
            disabled={!start}
            aria-label="Previous nodes"
            onClick={() => setOffset(start - pageSize)}
          >
            <ArrowLeftGlyph />
          </Button>
          <span role="status">
            {start + 1}–{start + page.length} of {branches.length}
          </span>
          <Button
            variant="ghost"
            disabled={start + page.length >= branches.length}
            aria-label="Next nodes"
            onClick={() => setOffset(start + pageSize)}
          >
            <ArrowRightGlyph />
          </Button>
        </div>
      )}
    </>
  );
}

function describe(node: KnowledgeGraphNode) {
  if (node.agent === MARKDOWN_FOLDER_ADAPTER_ID) return 'Folder file';
  if (node.agent === 'station.personal-notes') return 'Personal note';
  if (node.agent === 'station-task-learning') return 'Task learning';
  return [node.type, node.agent].filter(Boolean).join(' · ');
}

function indexGraph({ nodes, edges }: KnowledgeGraph) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const links = new Map<
    string,
    { node: KnowledgeGraphNode; incoming: boolean; reason: string }[]
  >();
  function add(id: string, other: string, incoming: boolean, reason: string) {
    const node = byId.get(other);
    if (!node) return;
    const rows = links.get(id) ?? [];
    rows.push({ node, incoming, reason });
    links.set(id, rows);
  }
  for (const edge of edges) {
    const source = edge.kind === 'source';
    const reason =
      edge.label || (source || edge.kind === 'related' ? '' : edge.kind);
    add(
      edge.source,
      edge.target,
      false,
      [source ? 'Based on' : 'Links to', reason].filter(Boolean).join(' · '),
    );
    add(
      edge.target,
      edge.source,
      true,
      [source ? 'Source for' : 'Linked from', reason]
        .filter(Boolean)
        .join(' · '),
    );
  }
  const count = (id: string) => links.get(id)?.length ?? 0;
  const ranked = [...nodes].sort(
    (a, b) => count(b.id) - count(a.id) || a.title.localeCompare(b.title),
  );
  return { byId, links, ranked, count };
}

export function KnowledgeMap({
  root,
  authority,
  onEditingChange,
}: {
  root: KnowledgeStoreRoot & { registrationId: string };
  authority: ApiRequestScope;
  onEditingChange: (value: boolean) => void;
}) {
  const [focus, setFocus] = useState<string>();
  const [savedId, setSavedId] = useState<string>();
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState<{ target?: KnowledgeGraphNode }>();
  const query = useKnowledgeGraphQuery(root.id, {
    expectedRegistrationId: root.registrationId,
    requestScope: authority,
    requireRequestScope: true,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const graph = useMemo(
    () => query.data && indexGraph(query.data),
    [query.data],
  );
  const back = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const interacted = useRef(false);
  const loading = query.isFetching || query.isPending;
  useLayoutEffect(() => {
    if (!draft) return;
    onEditingChange(true);
    return () => onEditingChange(false);
  }, [draft, onEditingChange]);
  useEffect(() => {
    if (!interacted.current || loading || draft) return;
    (focus ? back.current : input.current)?.focus();
  }, [focus, loading, draft]);
  function select(id?: string) {
    if (!id) setFilter('');
    interacted.current = true;
    setFocus(id);
  }
  if (draft)
    return (
      <div className="knowledge-source-search">
        <PersonalRecordEditor
          rootId={root.id}
          registrationId={root.registrationId}
          authority={authority}
          linkTo={draft.target}
          onClose={(saved) => {
            setDraft(undefined);
            if (saved) {
              setFilter('');
              setSavedId(saved.id);
              select(saved.id);
              void query.refetch();
            }
          }}
        />
      </div>
    );
  if (loading) return <Skeleton variant="block" />;
  if (query.isError || !graph || !query.data)
    return (
      <ErrorState
        variant="compact"
        title="Couldn't load graph"
        description="Refresh sources or check that your Station supports graphs."
        action={<Button onClick={() => void query.refetch()}>Retry</Button>}
      />
    );
  const current = focus ? graph.byId.get(focus) : undefined;
  const needle = filter.trim().toLowerCase();
  const branches: Branch[] = current
    ? (graph.links.get(current.id) ?? []).map(
        ({ node, incoming, reason }, i) => ({
          key: `${node.id}:${i}`,
          title: node.title,
          detail: reason,
          incoming,
          open: () => select(node.id),
        }),
      )
    : graph.ranked
        .filter((node) => node.title.toLowerCase().includes(needle))
        .map((node) => ({
          key: node.id,
          title: node.title,
          detail: plural(graph.count(node.id), 'link'),
          open: () => select(node.id),
        }));
  return (
    <div className="knowledge-map">
      <div className="knowledge-map__bar">
        {focus ? (
          <Button variant="ghost" ref={back} onClick={() => select()}>
            <ArrowLeftGlyph /> All records
          </Button>
        ) : (
          <input
            type="search"
            ref={input}
            className="editor-input"
            placeholder="Find a title"
            aria-label="Find a title"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        )}
        {canAddPersonalNote(root) && (
          <Button onClick={() => setDraft({ target: current })}>
            {current && <LinkGlyph />}
            {current ? 'Add linked note' : 'Add note'}
          </Button>
        )}
      </div>
      {query.data.partial && (
        <p role="status">
          Partial graph ·{' '}
          {query.data.edgesTruncated
            ? `Showing the first ${query.data.edges.length.toLocaleString()} links.`
            : 'Some records or links couldn’t be shown.'}
        </p>
      )}
      {focus && !current && (
        <p role="status">
          {focus === savedId
            ? 'Note saved outside the current graph.'
            : 'This record isn’t in the current graph.'}
        </p>
      )}
      <MapBranches
        key={JSON.stringify([focus, filter])}
        linked={!!current}
        hub={
          current ? (
            <>
              <DocumentGlyph />
              <strong>{current.title}</strong>
              <span>{describe(current)}</span>
              {current.updatedAt && (
                <time dateTime={current.updatedAt}>
                  Updated {new Date(current.updatedAt).toLocaleDateString()}
                </time>
              )}
              <span>{plural(branches.length, 'link')}</span>
            </>
          ) : (
            <>
              <FolderGlyph />
              <strong>{root.displayName}</strong>
              <span>
                {plural(graph.ranked.length, 'record')} ·{' '}
                {plural(query.data.edges.length, 'link')}
              </span>
            </>
          )
        }
        branches={branches}
      />
      {!branches.length && (
        <p role="status">
          {current
            ? 'No links yet.'
            : needle
              ? 'No matching titles.'
              : 'No records to show.'}
        </p>
      )}
    </div>
  );
}
