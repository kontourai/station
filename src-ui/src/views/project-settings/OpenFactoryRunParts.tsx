import type {
  OpenFactoryChangeView,
  OpenFactoryDefinitionView,
  OpenFactoryPlanView,
  OpenFactoryRunDiagnostic,
  OpenFactoryRunStatus,
  OpenFactoryStageHostView,
} from '@kontourai/station-contracts/open-factory-run';
import {
  OPEN_FACTORY_LOCAL_ENGINE,
  OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE,
} from '@kontourai/station-contracts/open-factory-run';
import type { SemanticTone } from '@kontourai/ui/react';
import { type ReactNode, useId, useState } from 'react';
import { Count } from '../../components/Count';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { PageCallout } from '../../components/PageCallout';
import { StatusChip } from '../../components/StatusChip';
import { Tag } from '../../components/Tag';
import { plural } from '../../utils/plural';

export const READ_ONLY_HOST_LABEL = 'Station read-only host';

/** Display only known labels for local stage hosts. */
export function hostLabel(host: string | null): string {
  if (host === OPEN_FACTORY_READ_ONLY_REVIEW_ENGINE)
    return READ_ONLY_HOST_LABEL;
  if (host === OPEN_FACTORY_LOCAL_ENGINE) return 'Local Ollama agent';
  return host ?? 'Not mapped';
}

export const short = (value: string | null | undefined, length = 12) =>
  value ? value.replace(/^sha256:/, '').slice(0, length) : '—';

/**
 * Show both execution modes before the operator chooses a host.
 */
export function RehearsalLimits() {
  return (
    <PageCallout
      calloutId="open-factory-rehearsal-limits"
      ariaLabel="How stages run"
      tone="warning"
      title="Choose how stages run"
    >
      <p className="open-factory-run__line">
        Rehearsals record git facts without a model. A local run sends stage
        prompts to the Ollama model you grant access to.
      </p>
      <p className="open-factory-run__line">
        Only you can answer human gates. A model answer cannot approve work.
      </p>
      <p className="open-factory-run__line">
        Neither mode verifies evidence or approves a release.
      </p>
    </PageCallout>
  );
}

/** One row of the support matrix: what this Station runs and what it refuses. */
const SUPPORT: Array<{ what: string; here: 'yes' | 'no'; note: string }> = [
  {
    what: 'factory.yaml with schemaVersion 0.2.0',
    here: 'yes',
    note: 'Local runs require clean blueprint files at the current commit.',
  },
  {
    what: 'One worker (the foreman), inline stages',
    here: 'yes',
    note: 'Choose a rehearsal or a Project agent with a local Ollama model.',
  },
  {
    what: 'Unconditional stage order',
    here: 'yes',
    note: 'Each stage goes to one next stage.',
  },
  {
    what: 'Human gates with a fixed answer list',
    here: 'yes',
    note: 'You choose the answers and which need a note.',
  },
  {
    what: 'networkPolicy: {} and model: auto',
    here: 'yes',
    note: 'Rehearsals stay offline. Model calls go only to local Ollama.',
  },
  {
    what: 'External providers or agents with tools',
    here: 'no',
    note: 'Station can’t yet enforce network, tool and write limits on them.',
  },
  {
    what: 'Child runs, several workers, decision branches',
    here: 'no',
    note: 'Refused before access is granted.',
  },
  {
    what: 'Evidence, secrets, skills, hooks, runners and unknown extensions',
    here: 'no',
    note: 'Station names each unsupported setting.',
  },
  {
    what: 'Automations declared in the Factory',
    here: 'no',
    note: 'Listed for review only.',
  },
];

export function SupportMatrix() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="open-factory-run__folded">
      <DisclosureToggle
        expanded={open}
        controls={id}
        onToggle={() => setOpen((value) => !value)}
      >
        What this Station supports
      </DisclosureToggle>
      <div id={id} hidden={!open} className="open-factory-run__folded-body">
        <table className="open-factory-run__table">
          <caption className="open-factory-run__muted">
            Rehearsal and local model hosts, version 1
          </caption>
          <thead>
            <tr>
              <th scope="col">Blueprint feature</th>
              <th scope="col">Here</th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            {SUPPORT.map((row) => (
              <tr key={row.what}>
                <th scope="row">{row.what}</th>
                <td>
                  <StatusChip
                    tone={row.here === 'yes' ? 'positive' : 'negative'}
                  >
                    {row.here === 'yes' ? 'Supported' : 'Refused'}
                  </StatusChip>
                </td>
                <td>{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const RUN_STATUS: Record<
  OpenFactoryRunStatus,
  { label: string; tone: SemanticTone }
> = {
  active: { label: 'Running', tone: 'active' },
  completed: { label: 'Finished', tone: 'neutral' },
  canceled: { label: 'Canceled', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'negative' },
  blocked: { label: 'Blocked', tone: 'negative' },
};

export function runBadge(
  status: OpenFactoryRunStatus,
  waiting: boolean,
  paused: boolean,
): { label: string; tone: SemanticTone } {
  if (status === 'active' && paused)
    return { label: 'Paused', tone: 'caution' };
  if (status === 'active' && waiting)
    return { label: 'Needs your answer', tone: 'caution' };
  return RUN_STATUS[status];
}

const CATEGORY: Record<string, string> = {
  unsupported: 'Unsupported',
  invalid: 'Invalid',
  refused: 'Not read',
  unresolved: 'Needs a shared component',
};

export function DiagnosticList({
  diagnostics,
  title = 'Problems',
}: {
  diagnostics: OpenFactoryRunDiagnostic[];
  title?: string;
}) {
  const id = useId();
  if (diagnostics.length === 0) return null;
  return (
    <section className="open-factory-run__group" aria-labelledby={id}>
      <h4 id={id} className="open-factory-run__group-title">
        {title} <Count value={diagnostics.length} />
      </h4>
      <ul className="open-factory-run__list">
        {diagnostics.map((diagnostic, index) => (
          <li
            // Diagnostics have no identity; the server's order is stable.
            key={index}
            className="open-factory-run__card"
          >
            <div className="open-factory-run__head">
              <Tag>{CATEGORY[diagnostic.category] ?? diagnostic.category}</Tag>
              <span>{diagnostic.message}</span>
            </div>
            {diagnostic.hint && (
              <p className="open-factory-run__muted">{diagnostic.hint}</p>
            )}
            <p className="open-factory-run__meta">
              {diagnostic.file && <code>{diagnostic.file}</code>}
              {diagnostic.pointer && <code>{diagnostic.pointer}</code>}
              <span>{diagnostic.code}</span>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Folded({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="open-factory-run__folded">
      <DisclosureToggle
        expanded={open}
        controls={id}
        onToggle={() => setOpen((value) => !value)}
      >
        {label}
      </DisclosureToggle>
      <div id={id} hidden={!open} className="open-factory-run__folded-body">
        {open ? children : null}
      </div>
    </div>
  );
}

export function DefinitionFacts({
  definition,
  change,
}: {
  definition: OpenFactoryDefinitionView;
  change: OpenFactoryChangeView | null;
}) {
  return (
    <dl className="open-factory-run__facts">
      <div>
        <dt>Commit</dt>
        <dd>
          <code title={definition.commit}>{short(definition.commit)}</code>
        </dd>
      </div>
      <div>
        <dt>Factory folder</dt>
        <dd>
          {definition.root ? <code>{definition.root}</code> : 'Repository root'}
        </dd>
      </div>
      <div>
        <dt>Factory digest</dt>
        <dd>
          <code title={definition.factoryDigest ?? undefined}>
            {short(definition.factoryDigest, 16)}
          </code>
        </dd>
      </div>
      <div>
        <dt>Spec</dt>
        <dd>{`Version ${definition.specVersion}`}</dd>
      </div>
      <div>
        <dt>Compared</dt>
        <dd>
          {change ? (
            <>
              <code title={change.base}>{short(change.base, 8)}</code>
              {' … '}
              <code title={change.head}>{short(change.head, 8)}</code>
              {` · ${plural(change.totalPaths, 'path')}`}
            </>
          ) : (
            'No change range'
          )}
        </dd>
      </div>
    </dl>
  );
}

export function ChangePaths({ change }: { change: OpenFactoryChangeView }) {
  if (change.paths.length === 0)
    return <p className="open-factory-run__muted">The paths are unchanged.</p>;
  return (
    <Folded label={`Changed paths (${change.totalPaths})`}>
      <ul className="open-factory-run__plain">
        {change.paths.map((path) => (
          <li key={path.path}>
            <Tag>{path.status}</Tag> <code>{path.path}</code>
            {path.added !== null && path.deleted !== null && (
              <span className="open-factory-run__muted">
                {` +${path.added} −${path.deleted}`}
              </span>
            )}
          </li>
        ))}
      </ul>
      {change.truncated && (
        <p className="open-factory-run__muted">
          {`Showing ${change.paths.length} of ${change.totalPaths}.`}
        </p>
      )}
    </Folded>
  );
}

export function StageHostSummary({ host }: { host: OpenFactoryStageHostView }) {
  return (
    <section className="open-factory-run__group" aria-label="Stage host">
      <h4 className="open-factory-run__group-title">
        {host.label} <Tag>{`Version ${host.version}`}</Tag>
      </h4>
      <dl className="open-factory-run__facts">
        <div>
          <dt>Model</dt>
          <dd>{host.runsModel ? 'Local Ollama' : 'None'}</dd>
        </div>
        <div>
          <dt>Network</dt>
          <dd>{host.runsModel ? 'Local Ollama only' : 'None'}</dd>
        </div>
        <div>
          <dt>Files</dt>
          <dd>Git objects, read-only</dd>
        </div>
        <div>
          <dt>Repository code</dt>
          <dd>Never run</dd>
        </div>
        <div>
          <dt>Tools</dt>
          <dd>None</dd>
        </div>
      </dl>
      <ul className="open-factory-run__plain open-factory-run__muted">
        {host.limitations.map((limit) => (
          <li key={limit}>{limit}</li>
        ))}
      </ul>
    </section>
  );
}

/** Stages in order with their worker, prompt (shown, not followed) and gates. */
export function PlanStages({ plan }: { plan: OpenFactoryPlanView }) {
  const mapped = new Map(
    plan.workers.map((worker) => [worker.name, worker.mappedHost]),
  );
  return (
    <ol className="open-factory-run__stages" aria-label="Stages">
      {plan.stages.map((stage) => (
        <li key={stage.name} className="open-factory-run__card">
          <div className="open-factory-run__head">
            <span className="open-factory-run__name">
              {stage.displayName ?? stage.name}
            </span>
            <Tag>{`${stage.worker} → ${hostLabel(mapped.get(stage.worker) ?? null)}`}</Tag>
            {stage.pauses.length > 0 && (
              <StatusChip tone="caution">Human gate</StatusChip>
            )}
          </div>
          {(stage.inputs || stage.outputs) && (
            <dl className="open-factory-run__io">
              {stage.inputs && (
                <div>
                  <dt>Inputs</dt>
                  <dd>{stage.inputs}</dd>
                </div>
              )}
              {stage.outputs && (
                <div>
                  <dt>Outputs</dt>
                  <dd>{stage.outputs}</dd>
                </div>
              )}
            </dl>
          )}
          <Folded
            label={
              stage.prompt.source === 'inline'
                ? 'Stage instructions (display only)'
                : `Stage instructions from ${stage.prompt.file} (display only)`
            }
          >
            {stage.prompt.source === 'inline' ? (
              <span className="open-factory-run__verbatim">
                {stage.prompt.text}
              </span>
            ) : (
              <p className="open-factory-run__muted">
                <code>{stage.prompt.file}</code>
                {` · sha256 ${short(stage.prompt.sha256, 16)} · ${stage.prompt.bytes} bytes`}
              </p>
            )}
          </Folded>
          {stage.pauses.map((pause) => (
            <div key={pause.gate} className="open-factory-run__gate">
              <p>
                <strong>{pause.gate}</strong>
                {pause.answers ? (
                  <>
                    {' · '}
                    {pause.answers.map((answer) => (
                      <Tag key={answer}>
                        {pause.notesRequired.includes(answer)
                          ? `${answer} (note)`
                          : answer}
                      </Tag>
                    ))}
                  </>
                ) : (
                  ' · No answers chosen'
                )}
              </p>
              <p className="open-factory-run__muted">{pause.prompt}</p>
            </div>
          ))}
          <p className="open-factory-run__meta">
            {stage.route.kind === 'always'
              ? stage.route.target === 'end'
                ? 'Then: end'
                : `Then: ${stage.route.target}`
              : 'Then: a decision'}
          </p>
        </li>
      ))}
      {plan.unreachableStages.length > 0 && (
        <li className="open-factory-run__muted">
          {`Unreachable: ${plan.unreachableStages.join(', ')}`}
        </li>
      )}
    </ol>
  );
}
