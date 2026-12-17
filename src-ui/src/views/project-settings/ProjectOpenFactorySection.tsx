import type {
  ProjectOpenFactoryDiagnostic,
  ProjectOpenFactoryInspectedView,
  ProjectOpenFactorySource,
  ProjectOpenFactoryStatus,
  ProjectOpenFactoryView,
} from '@kontourai/station-contracts/project-open-factory';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import type { SemanticTone } from '@kontourai/ui/react';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Count } from '../../components/Count';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { StatusSummary } from '../../components/StatusSummary';
import { Empty, ErrorState, SkeletonBlock } from '../../components/state';
import { Tag } from '../../components/Tag';
import { formatBytes } from '../../utils/formatBytes';
import { plural } from '../../utils/plural';
import { ProjectOpenFactoryInventory } from './ProjectOpenFactoryInventory';
import {
  factoryReadFailure,
  fetchProjectOpenFactory,
  ProjectOpenFactoryReadError,
} from './projectOpenFactoryClient';
import './ProjectOpenFactorySection.css';

/** Problems shown before "Show all". */
const FIRST_PROBLEMS = 5;

const STATUS: Record<
  ProjectOpenFactoryStatus,
  { label: string; tone: SemanticTone; summary: string }
> = {
  complete: {
    label: 'Complete',
    tone: 'positive',
    summary: 'Every declared file was read and resolved on this Station.',
  },
  incomplete: {
    label: 'Incomplete',
    tone: 'caution',
    summary: 'Some parts depend on shared components or were not read.',
  },
  invalid: {
    label: 'Invalid',
    tone: 'negative',
    summary: 'It breaks a rule of its spec. Fix the problems below.',
  },
  unsupported: {
    label: 'Unsupported version',
    tone: 'negative',
    summary: 'Station reads schemaVersion 0.2.0 only.',
  },
};

const CATEGORY_LABEL: Record<ProjectOpenFactoryDiagnostic['category'], string> =
  {
    invalid: 'Invalid',
    unsupported: 'Unsupported',
    unresolved: 'Needs a shared component',
    refused: 'Not read',
  };

function sourceText(source: ProjectOpenFactorySource): string {
  if (source.kind === 'not-a-repository') return 'Not a git checkout';
  if (source.kind === 'unknown') return 'Commit unknown';
  const commit = source.commit
    ? `Commit ${source.commit.slice(0, 12)}`
    : 'No commits yet';
  return source.changed ? `${commit} · uncommitted changes` : commit;
}

function location(diagnostic: ProjectOpenFactoryDiagnostic): string | null {
  if (!diagnostic.file) return null;
  const line =
    diagnostic.line !== null
      ? `:${diagnostic.line}${diagnostic.column !== null ? `:${diagnostic.column}` : ''}`
      : '';
  return `${diagnostic.file}${line}`;
}

function ProblemList({
  diagnostics,
  dropped,
}: {
  diagnostics: ProjectOpenFactoryDiagnostic[];
  dropped: number;
}) {
  const [all, setAll] = useState(false);
  const listId = useId();
  const shown = all ? diagnostics : diagnostics.slice(0, FIRST_PROBLEMS);
  const hidden = diagnostics.length - shown.length;
  return (
    <section
      className="open-factory__group"
      aria-labelledby={`${listId}-heading`}
    >
      <h3 id={`${listId}-heading`} className="open-factory__group-title">
        Problems <Count value={diagnostics.length + dropped} />
      </h3>
      <ul id={listId} className="open-factory__problems">
        {shown.map((diagnostic, index) => {
          const where = location(diagnostic);
          return (
            <li
              // Diagnostics have no identity of their own; their order is stable.
              key={index}
              className="open-factory__problem"
            >
              <div className="open-factory__problem-head">
                <StatusChip
                  tone={
                    diagnostic.severity === 'error' ? 'negative' : 'caution'
                  }
                >
                  {diagnostic.severity === 'error' ? 'Error' : 'Warning'}
                </StatusChip>
                <Tag>{CATEGORY_LABEL[diagnostic.category]}</Tag>
                <span className="open-factory__problem-message">
                  {diagnostic.message}
                </span>
              </div>
              {diagnostic.hint && (
                <p className="open-factory__muted">{diagnostic.hint}</p>
              )}
              <p className="open-factory__problem-meta">
                {where && <code>{where}</code>}
                {diagnostic.pointer && <code>{diagnostic.pointer}</code>}
                <span>{diagnostic.code}</span>
              </p>
            </li>
          );
        })}
      </ul>
      {hidden > 0 && (
        <DisclosureToggle
          expanded={all}
          controls={listId}
          onToggle={() => setAll(true)}
        >
          Show all {plural(diagnostics.length, 'problem')}
        </DisclosureToggle>
      )}
      {dropped > 0 && (
        <p className="open-factory__muted">
          {`${plural(dropped, 'more problem')} not listed.`}
        </p>
      )}
    </section>
  );
}

function InspectedFactory({ view }: { view: ProjectOpenFactoryInspectedView }) {
  const status = STATUS[view.status];
  const checkedAt = Date.parse(view.checkedAt);
  return (
    <div className="open-factory content-stack">
      <StatusSummary
        title={view.inventory?.factory.name ?? 'factory.yaml'}
        badge={{ label: status.label, tone: status.tone }}
        checkedAt={Number.isFinite(checkedAt) ? checkedAt : null}
      />
      <p className="open-factory__muted">
        {status.summary} Inspecting it does not approve running anything.
      </p>
      <dl className="open-factory__facts">
        <div>
          <dt>Spec</dt>
          <dd>
            {view.spec.declaredVersion
              ? `Version ${view.spec.declaredVersion}`
              : 'No schemaVersion'}
          </dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>{sourceText(view.source)}</dd>
        </div>
        <div>
          <dt>Digest</dt>
          <dd>
            <code title={view.digest}>{view.digest.slice(0, 16)}</code>
          </dd>
        </div>
        <div>
          <dt>Read</dt>
          <dd>
            {`${plural(view.summary.filesRead, 'file')} · ${formatBytes(view.summary.bytesRead)}`}
          </dd>
        </div>
      </dl>
      {view.diagnostics.length + view.summary.droppedDiagnostics > 0 && (
        <ProblemList
          diagnostics={view.diagnostics}
          dropped={view.summary.droppedDiagnostics}
        />
      )}
      {view.inventory && (
        <ProjectOpenFactoryInventory inventory={view.inventory} />
      )}
    </div>
  );
}

function Answer({ view }: { view: ProjectOpenFactoryView }) {
  if (view.state === 'absent')
    return view.reason === 'no-checkout' ? (
      <Empty
        label="No checkout on this Station"
        description="Set this Project’s working folder in Workspace, then inspect again."
      />
    ) : (
      <Empty
        label="No factory.yaml"
        description="This Project’s checkout has no factory.yaml at its root."
      />
    );
  return <InspectedFactory view={view} />;
}

/**
 * Project settings → Open Factory, behind the `open-factory-inspection`
 * preview. Nothing is read until the person asks; each ask reads the
 * checkout again. Every value is rendered as text: prompts, conditions and
 * commands are shown, never interpreted or run.
 */
export function ProjectOpenFactorySection({
  slug,
  projectId,
  authority,
}: {
  slug: string;
  projectId: string;
  authority: ApiRequestScope;
}) {
  const [asked, setAsked] = useState(false);
  const read = useQuery({
    queryKey: [
      'project-open-factory',
      authority.apiBase,
      authority.authorityKey,
      projectId,
      slug,
    ],
    enabled: false,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      fetchProjectOpenFactory(authority, slug, projectId, signal),
  });
  const inspect = () => {
    setAsked(true);
    void read.refetch();
  };
  const finished = asked && read.isFetchedAfterMount && !read.isFetching;
  const view = finished && read.isSuccess ? read.data : undefined;
  return (
    <PageSection
      id="section-open-factory"
      className="project-settings__section"
      title="Factory"
      description="What this Project’s factory.yaml declares. Station reads it only when you ask and never runs it."
      actions={
        <Button
          variant={view ? 'secondary' : 'primary'}
          pending={read.isFetching}
          pendingLabel="Reading…"
          onClick={inspect}
        >
          {view ? 'Inspect again' : 'Inspect factory.yaml'}
        </Button>
      }
    >
      {asked && read.isFetching && (
        <SkeletonBlock count={3} label="Reading factory.yaml" />
      )}
      {finished && read.isError && (
        <ErrorState
          variant="compact"
          title={
            read.error instanceof ProjectOpenFactoryReadError &&
            read.error.kind === 'preview-off'
              ? 'Factory inspection is off'
              : 'Couldn’t read factory.yaml'
          }
          description={factoryReadFailure(read.error)}
          action={
            <Button disabled={read.isFetching} onClick={inspect}>
              Retry
            </Button>
          }
        />
      )}
      {view && <Answer view={view} />}
    </PageSection>
  );
}
