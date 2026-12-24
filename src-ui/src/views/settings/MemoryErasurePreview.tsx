import {
  getJson,
  useApiQuery,
  useFeaturePreviewsQuery,
} from '@kontourai/station-sdk';
import { useState } from 'react';
import { z } from 'zod/v3';
import { Button } from '../../components/Button';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

const responseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    kind: z.enum(['record', 'proposal']),
    id: z.string(),
    title: z.string(),
  }),
});
const proposalListSchema = z.object({
  success: z.literal(true),
  data: z.array(
    z.object({
      id: z.string(),
      candidate: z.object({ title: z.string() }),
      erasure: z.unknown().optional(),
    }),
  ),
});

class MemoryLookupError extends Error {
  constructor(readonly kind: 'not-found' | 'unavailable') {
    super(kind);
  }
}

export function MemoryErasurePreview() {
  const scope = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery();
  const enabled = previews.data?.some(
    (item) => item.id === 'private-memory' && item.enabled,
  );
  if (!scope?.isCurrent() || !enabled) return null;
  return (
    <MemoryLookupDisclosure
      key={JSON.stringify([scope.apiBase, scope.authorityKey])}
      scope={scope}
    />
  );
}

type LookupScope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

function MemoryLookupDisclosure({ scope }: { scope: LookupScope }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="knowledge-store-section__details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Look up a memory or proposal by ID</summary>
      {open && <MemoryLookup scope={scope} />}
    </details>
  );
}

function MemoryLookup({ scope }: { scope: LookupScope }) {
  const [kind, setKind] = useState<'record' | 'proposal'>('record');
  const [id, setId] = useState('');
  const [target, setTarget] = useState<{
    kind: 'record' | 'proposal';
    id: string;
  } | null>(null);
  const scopeKey = [scope.apiBase, scope.authorityKey];
  const proposals = useApiQuery(
    ['memory', 'proposals', ...scopeKey],
    async (signal) => {
      if (!scope.isCurrent()) throw new MemoryLookupError('unavailable');
      const response = await getJson(
        `${scope.apiBase}/api/knowledge/memory/proposals`,
        { requestScope: scope, signal },
      );
      if (response.status === 404) throw new MemoryLookupError('not-found');
      if (!response.ok) throw new MemoryLookupError('unavailable');
      const result = proposalListSchema.parse(await response.json()).data;
      if (!scope.isCurrent()) throw new MemoryLookupError('unavailable');
      return result
        .filter((item) => !item.erasure)
        .map((item) => ({ id: item.id, title: item.candidate.title }));
    },
    {
      retry: false,
      staleTime: 0,
      gcTime: 0,
      cancelWhenInactive: true,
    },
  );
  const preview = useApiQuery(
    [
      'memory',
      'erasure-preview',
      ...scopeKey,
      target?.kind ?? null,
      target?.id ?? null,
    ],
    async (signal) => {
      if (!target || !scope.isCurrent())
        throw new MemoryLookupError('unavailable');
      const query = new URLSearchParams({ kind: target.kind, id: target.id });
      const response = await getJson(
        `${scope.apiBase}/api/knowledge/memory/erasure-preview?${query}`,
        { requestScope: scope, signal },
      );
      if (response.status === 404 || response.status === 400)
        throw new MemoryLookupError('not-found');
      if (!response.ok) throw new MemoryLookupError('unavailable');
      const result = responseSchema.parse(await response.json()).data;
      if (!scope.isCurrent()) throw new MemoryLookupError('unavailable');
      return result;
    },
    {
      enabled: Boolean(target),
      retry: false,
      staleTime: 0,
      gcTime: 0,
      cancelWhenInactive: true,
    },
  );
  if (!scope.isCurrent()) return null;
  const listMissing =
    proposals.error instanceof MemoryLookupError &&
    proposals.error.kind === 'not-found';
  const targetMissing =
    preview.error instanceof MemoryLookupError &&
    preview.error.kind === 'not-found';
  return (
    <section aria-label="Look up a memory" className="knowledge-memory-preview">
      <p>Erasing memories isn’t available yet.</p>
      <h3>Proposals</h3>
      {proposals.isFetching && (
        <SkeletonBlock count={1} label="Loading proposals" />
      )}
      {listMissing && (
        <Empty
          label="Private memory is unavailable"
          description="Check that Private memory is on in Your knowledge and that you have access."
        />
      )}
      {proposals.isError && !listMissing && (
        <ErrorState
          title="Couldn't load proposals"
          action={
            <Button onClick={() => void proposals.refetch()}>Retry</Button>
          }
        />
      )}
      {!proposals.isFetching &&
        !proposals.isError &&
        proposals.data?.length === 0 && (
          <Empty label="Proposals will appear here" />
        )}
      {!proposals.isFetching &&
        !proposals.isError &&
        proposals.data &&
        proposals.data.length > 0 && (
          <ul>
            {proposals.data.map((proposal) => (
              <li key={proposal.id}>
                {proposal.title}{' '}
                <Button
                  onClick={() => {
                    setKind('proposal');
                    setId(proposal.id);
                    setTarget({ kind: 'proposal', id: proposal.id });
                  }}
                >
                  Look up proposal
                </Button>
              </li>
            ))}
          </ul>
        )}
      <div className="knowledge-memory-preview__form">
        <label>
          Type{' '}
          <select
            className="editor-input"
            value={kind}
            onChange={(event) => {
              setKind(
                event.target.value === 'proposal' ? 'proposal' : 'record',
              );
              setTarget(null);
            }}
          >
            <option value="record">Record</option>
            <option value="proposal">Proposal</option>
          </select>
        </label>
        <label>
          ID{' '}
          <input
            className="editor-input"
            value={id}
            maxLength={200}
            onChange={(event) => {
              setId(event.target.value);
              setTarget(null);
            }}
          />
        </label>
        <Button
          disabled={!id.trim() || preview.isFetching}
          onClick={() => setTarget({ kind, id: id.trim() })}
        >
          Look up
        </Button>
      </div>
      {preview.isFetching && (
        <SkeletonBlock count={1} label="Looking up memory" />
      )}
      {targetMissing && <p>That ID doesn’t match a memory or proposal.</p>}
      {preview.isError && !targetMissing && (
        <ErrorState
          title="Couldn't load memory"
          action={<Button onClick={() => void preview.refetch()}>Retry</Button>}
        />
      )}
      {!preview.isError && preview.data && target && (
        <div>
          <h3>{preview.data.title}</h3>
          <p>
            Found {preview.data.kind} · {preview.data.id}
          </p>
          <p>
            Station can’t show which answers use this memory or what else
            erasing it would remove.
          </p>
          <p>
            <a href="https://github.com/kontourai/surface/issues/360">
              About claim impact
            </a>
            {' · '}
            <a href="https://github.com/kontourai/station/issues/4593">
              About erasure
            </a>
          </p>
        </div>
      )}
    </section>
  );
}
