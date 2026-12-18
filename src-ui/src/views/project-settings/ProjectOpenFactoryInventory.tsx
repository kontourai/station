import type {
  ProjectOpenFactoryInventory as InventoryView,
  ProjectOpenFactoryAutomation,
  ProjectOpenFactoryEdge,
  ProjectOpenFactoryExecution,
  ProjectOpenFactoryGate,
  ProjectOpenFactoryMcpServer,
  ProjectOpenFactoryModelSelection,
  ProjectOpenFactoryNetworkPolicy,
  ProjectOpenFactoryScope,
  ProjectOpenFactorySetting,
  ProjectOpenFactoryStage,
  ProjectOpenFactoryWorker,
  ProjectOpenFactoryWorkerReference,
} from '@kontourai/station-contracts/project-open-factory';
import { type ReactNode, useId, useState } from 'react';
import { Count } from '../../components/Count';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { StatusChip } from '../../components/StatusChip';
import { Tag } from '../../components/Tag';
import { plural } from '../../utils/plural';

const ROLE_LABEL: Record<string, string> = {
  foreman: 'Foreman',
  triage: 'Triage',
  spec: 'Spec',
  implement: 'Implement',
  review: 'Review',
  verify: 'Verify',
  custom: 'Custom',
};

function workerText(reference: ProjectOpenFactoryWorkerReference): string {
  return reference.kind === 'local' ? reference.name : reference.reference;
}

function selectionText(selection: ProjectOpenFactoryModelSelection): string {
  if (selection.kind === 'model') return `Model ${selection.model}`;
  return [
    selection.type ? `Harness ${selection.type}` : 'Default harness',
    selection.model ? `model ${selection.model}` : 'its default model',
    selection.reasoningLevel && `reasoning ${selection.reasoningLevel}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function policyText(policy: ProjectOpenFactoryNetworkPolicy): string {
  if (policy.mode === 'none') return 'No network policy';
  if (policy.mode === 'deny-all') return 'Denies all other hosts';
  const parts = [
    policy.allowedHosts.length > 0 &&
      `Allows ${policy.allowedHosts.join(', ')}`,
    policy.deniedHosts.length > 0 && `Denies ${policy.deniedHosts.join(', ')}`,
  ].filter(Boolean);
  return parts.join(' · ') || 'Host rules';
}

/** A setting's value, or the reason only a runtime can say. */
function Setting<T>({
  setting,
  render,
}: {
  setting: ProjectOpenFactorySetting<T>;
  render: (value: T) => ReactNode;
}) {
  return setting.resolved ? (
    render(setting.value)
  ) : (
    <span className="open-factory__muted">
      Set by a shared component · {setting.reason}
    </span>
  );
}

function Group({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="open-factory__group" aria-labelledby={id}>
      <h3 id={id} className="open-factory__group-title">
        {title}
        {count !== undefined && <Count value={count} />}
      </h3>
      {children}
    </section>
  );
}

/** Folded detail that is long, verbatim or sensitive. Closed until asked. */
function Folded({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="open-factory__folded">
      <DisclosureToggle
        expanded={open}
        controls={id}
        onToggle={() => setOpen((value) => !value)}
      >
        {label}
      </DisclosureToggle>
      <div id={id} hidden={!open} className="open-factory__folded-body">
        {open && children}
      </div>
    </div>
  );
}

function Transitions({
  edges,
  lead,
}: {
  edges: ProjectOpenFactoryEdge[];
  lead: string;
}) {
  if (edges.length === 0) return null;
  const label = (edge: ProjectOpenFactoryEdge) =>
    edge.target === 'end' ? 'End' : edge.target;
  if (edges.length === 1 && edges[0].when === null)
    return (
      <p className="open-factory__transition">
        {lead} <strong>{label(edges[0])}</strong>
      </p>
    );
  return (
    <div className="open-factory__transition">
      <p>{edges.length > 1 ? `Branches to ${edges.length} stages` : lead}</p>
      <ul className="open-factory__branches">
        {edges.map((edge) => (
          <li key={`${edge.target}:${edge.when ?? ''}`}>
            <strong>{label(edge)}</strong>
            {edge.when ? ` when ${edge.when}` : ' otherwise'}
          </li>
        ))}
      </ul>
    </div>
  );
}

const EXECUTION_LABEL: Record<ProjectOpenFactoryStage['execution'], string> = {
  inline: 'Inline',
  'child-run': 'Delegated',
  imported: 'Imported',
};

function stageWorkerText(
  stage: ProjectOpenFactoryStage,
  scopeWorker: ProjectOpenFactoryWorkerReference,
): string {
  if (!stage.worker)
    return `Staffed by ${stage.importReference ?? 'a shared blueprint'}`;
  return stage.execution === 'child-run'
    ? `Handed from ${workerText(scopeWorker)} to ${workerText(stage.worker)}`
    : `Run by ${workerText(stage.worker)}`;
}

/** Inputs and outputs, when the stage declares either. */
function StageIo({ stage }: { stage: ProjectOpenFactoryStage }) {
  const rows = [
    ['Inputs', stage.inputs],
    ['Outputs', stage.outputs],
  ].filter((row): row is [string, string] => Boolean(row[1]));
  if (rows.length === 0) return null;
  return (
    <dl className="open-factory__io">
      {rows.map(([label, text]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  );
}

function GateItem({ gate }: { gate: ProjectOpenFactoryGate }) {
  return (
    <div className="open-factory__gate">
      <div className="open-factory__stage-head">
        <StatusChip tone="caution">Human gate</StatusChip>
        <code>{gate.name}</code>
        {gate.when && (
          <span className="open-factory__muted">when {gate.when}</span>
        )}
      </div>
      <p>{gate.prompt}</p>
      <p className="open-factory__muted">Answers: {gate.outputs}</p>
    </div>
  );
}

function StagePrompt({
  prompt,
}: {
  prompt: ProjectOpenFactoryStage['prompt'];
}) {
  if (!prompt) return null;
  return (
    <Folded label="Stage instructions">
      {prompt.source === 'inline' ? (
        <p className="open-factory__verbatim">{prompt.text}</p>
      ) : (
        <p>
          From <code>{prompt.file}</code>
        </p>
      )}
    </Folded>
  );
}

function StageItem({
  stage,
  scopeWorker,
}: {
  stage: ProjectOpenFactoryStage;
  scopeWorker: ProjectOpenFactoryWorkerReference;
}) {
  return (
    <li className="open-factory__stage">
      <div className="open-factory__stage-head">
        <span className="open-factory__stage-name">
          {stage.displayName ?? stage.name}
        </span>
        {stage.displayName && <code>{stage.name}</code>}
        <Tag>{EXECUTION_LABEL[stage.execution]}</Tag>
        {!stage.reachable && (
          <StatusChip tone="caution">Not reachable</StatusChip>
        )}
      </div>
      <p className="open-factory__muted">
        {stageWorkerText(stage, scopeWorker)}
      </p>
      {stage.description && <p>{stage.description}</p>}
      <StageIo stage={stage} />
      {stage.gates.map((gate) => (
        <GateItem key={gate.name} gate={gate} />
      ))}
      <StagePrompt prompt={stage.prompt} />
      {stage.scope && <ScopeView scope={stage.scope} nested />}
      <Transitions edges={stage.edges} lead="Then" />
    </li>
  );
}

function ScopeView({
  scope,
  nested = false,
}: {
  scope: ProjectOpenFactoryScope;
  nested?: boolean;
}) {
  return (
    <div className={nested ? 'open-factory__scope--nested' : undefined}>
      <Transitions
        edges={scope.entry}
        lead={nested ? 'Inside, starts at' : 'Starts at'}
      />
      <ol
        className="open-factory__stages"
        aria-label={
          nested ? `Stages inside ${scope.path.at(-1) ?? 'scope'}` : 'Stages'
        }
      >
        {scope.stages.map((stage) => (
          <StageItem
            key={stage.name}
            stage={stage}
            scopeWorker={scope.worker}
          />
        ))}
      </ol>
      {!scope.endReachable && (
        <p className="open-factory__warning">
          No path from the start reaches End.
        </p>
      )}
    </div>
  );
}

function McpList({ servers }: { servers: ProjectOpenFactoryMcpServer[] }) {
  return (
    <ul className="open-factory__plain-list" aria-label="Tool servers">
      {servers.map((server) => {
        const names = [
          server.envNames.length > 0 &&
            `Environment ${server.envNames.join(', ')}`,
          server.headerNames.length > 0 &&
            `Headers ${server.headerNames.join(', ')}`,
        ].filter(Boolean);
        return (
          <li key={server.name}>
            <strong>{server.name}</strong>
            {server.transport === 'stdio' ? ' · local command' : ' · remote'}
            {(server.command || server.url) && (
              <code className="open-factory__verbatim">
                {server.command
                  ? [server.command, ...server.args].join(' ')
                  : server.url}
              </code>
            )}
            {names.length > 0 && (
              <span className="open-factory__muted open-factory__line">
                {names.join(' · ')}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** `worker:implementer` → `implementer (worker)`; `factory` stays as it is. */
function requesterText(requester: string): string {
  const split = requester.indexOf(':');
  if (split < 0)
    return requester === 'workerDefaults' ? 'worker defaults' : requester;
  return `${requester.slice(split + 1)} (${requester.slice(0, split)})`;
}

function ExecutionDetails({
  execution,
}: {
  execution: ProjectOpenFactoryExecution;
}) {
  return (
    <dl className="open-factory__io">
      <div>
        <dt>Secrets</dt>
        <dd>
          <Setting
            setting={execution.secrets}
            render={(names) => (names.length ? names.join(', ') : 'None')}
          />
        </dd>
      </div>
      <div>
        <dt>Tools (MCP)</dt>
        <dd>
          <Setting
            setting={execution.mcpServers}
            render={(servers) =>
              servers.length ? <McpList servers={servers} /> : 'None'
            }
          />
        </dd>
      </div>
      <div>
        <dt>Repositories</dt>
        <dd>
          <Setting
            setting={execution.requiredRepos}
            render={(repos) =>
              repos.length
                ? repos.map((repo) => `${repo.owner}/${repo.name}`).join(', ')
                : 'None'
            }
          />
        </dd>
      </div>
      <div>
        <dt>Network</dt>
        <dd>
          <Setting setting={execution.networkPolicy} render={policyText} />
        </dd>
      </div>
      <div>
        <dt>Hooks</dt>
        <dd>
          {execution.hooks.length
            ? execution.hooks
                .map((hook) => `${hook.format} ${hook.path}`)
                .join(', ')
            : 'None'}
        </dd>
      </div>
    </dl>
  );
}

function requestedCount(execution: ProjectOpenFactoryExecution): number {
  const size = <T,>(setting: ProjectOpenFactorySetting<T[]>) =>
    setting.resolved ? setting.value.length : 0;
  return (
    size(execution.secrets) +
    size(execution.mcpServers) +
    size(execution.requiredRepos) +
    execution.hooks.length
  );
}

function WorkerItem({ worker }: { worker: ProjectOpenFactoryWorker }) {
  const requested = requestedCount(worker.execution);
  return (
    <li className="open-factory__card">
      <div className="open-factory__stage-head">
        <span className="open-factory__stage-name">{worker.name}</span>
        <Setting
          setting={worker.role}
          render={(role) => <Tag>{ROLE_LABEL[role] ?? role}</Tag>}
        />
        {worker.extends && <Tag>Extends {worker.extends}</Tag>}
      </div>
      {worker.description && <p>{worker.description}</p>}
      <p className="open-factory__muted">
        <Setting setting={worker.execution.selection} render={selectionText} />
        {' · '}
        <Setting
          setting={worker.execution.runner}
          render={(runner) => (runner ? `Runner ${runner}` : 'Default runner')}
        />
      </p>
      {worker.skills.length > 0 && (
        <p className="open-factory__chips">
          {worker.skills.map((skill) => (
            <Tag key={skill.name}>
              {`${skill.name} · ${skill.scope === 'worker' ? 'this worker' : 'all workers'}`}
            </Tag>
          ))}
        </p>
      )}
      <Folded
        label={
          requested ? `Requested access · ${requested}` : 'Requested access'
        }
      >
        <ExecutionDetails execution={worker.execution} />
      </Folded>
    </li>
  );
}

function targetText(target: ProjectOpenFactoryAutomation['target']): string {
  if (target.kind === 'stage') return `Stage ${target.stage}`;
  if (target.worker === null) return 'The foreman';
  return target.defaulted
    ? `The foreman (${target.worker})`
    : `Worker ${target.worker}`;
}

function AutomationItem({
  automation,
}: {
  automation: ProjectOpenFactoryAutomation;
}) {
  return (
    <li className="open-factory__card">
      <div className="open-factory__stage-head">
        <span className="open-factory__stage-name">
          {automation.displayName ?? automation.name}
        </span>
        <StatusChip tone={automation.enabled ? 'active' : 'neutral'}>
          {automation.enabled ? 'Enabled' : 'Disabled'}
        </StatusChip>
      </div>
      <p className="open-factory__muted">{targetText(automation.target)}</p>
      <ul className="open-factory__plain-list">
        {automation.triggers.map((trigger, index) => (
          <li key={`${trigger.provider}:${trigger.event}:${index}`}>
            {trigger.schedule
              ? `Schedule ${trigger.schedule.cron}${trigger.schedule.name ? ` (${trigger.schedule.name})` : ''}`
              : `${trigger.provider} ${trigger.event}`}
            {trigger.filter && (
              <code className="open-factory__verbatim">{trigger.filter}</code>
            )}
          </li>
        ))}
      </ul>
      {automation.execution && (
        <Folded label="Requested access">
          <ExecutionDetails execution={automation.execution} />
        </Folded>
      )}
    </li>
  );
}

function accessFacts(inventory: InventoryView): Array<[string, string]> {
  const capabilities = inventory.capabilities;
  const cloud = [
    capabilities.cloudProviders.gcp && 'GCP',
    capabilities.cloudProviders.aws && 'AWS',
  ].filter(Boolean);
  return [
    ['Secrets', String(capabilities.secrets.length)],
    ['Tools (MCP)', String(capabilities.mcpServers.length)],
    ['Repositories', String(capabilities.repositories.length)],
    ['Hooks', String(capabilities.hooks.length)],
    [
      'Network',
      capabilities.networkPolicies.length
        ? capabilities.networkPolicies.map(policyText).join('; ')
        : 'No policy',
    ],
    ['Runners', String(inventory.runners.length)],
    ['Cloud identity', cloud.length ? cloud.join(', ') : 'None'],
    ['Inbound webhooks', String(capabilities.inboundWebhooks.length)],
  ];
}

/** A labelled list, or nothing when it is empty. */
function NamedList<T>({
  label,
  items,
  keyOf,
  render,
}: {
  label: string;
  items: readonly T[];
  keyOf: (item: T) => string;
  render: (item: T) => ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <ul className="open-factory__plain-list" aria-label={label}>
      {items.map((item) => (
        <li key={keyOf(item)}>{render(item)}</li>
      ))}
    </ul>
  );
}

function runnerText(runner: InventoryView['runners'][number]): string {
  return [
    runner.os,
    runner.arch,
    runner.dockerImage,
    runner.instanceShape &&
      `${runner.instanceShape.vcpus} vCPU, ${runner.instanceShape.memoryGb} GB`,
    runner.computerUse && 'computer use',
  ]
    .filter(Boolean)
    .join(' · ');
}

function CloudIdentity({
  providers,
}: {
  providers: InventoryView['capabilities']['cloudProviders'];
}) {
  return (
    <>
      {providers.gcp && (
        <p>
          GCP project <code>{providers.gcp.projectNumber}</code>
          {providers.gcp.serviceAccountEmail && (
            <>
              {' as '}
              <code>{providers.gcp.serviceAccountEmail}</code>
            </>
          )}
        </p>
      )}
      {providers.aws && (
        <p>
          AWS role <code>{providers.aws.roleArn}</code>
        </p>
      )}
    </>
  );
}

function AccessSummary({ inventory }: { inventory: InventoryView }) {
  const capabilities = inventory.capabilities;
  return (
    <>
      <dl className="open-factory__facts">
        {accessFacts(inventory).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Folded label="Show names and commands">
        <div className="content-stack">
          <NamedList
            label="Secrets"
            items={capabilities.secrets}
            keyOf={(secret) => secret.name}
            render={(secret) => (
              <>
                <code>{secret.name}</code>
                <span className="open-factory__muted">
                  {` · ${secret.requestedBy.map(requesterText).join(', ')}`}
                </span>
              </>
            )}
          />
          {capabilities.mcpServers.length > 0 && (
            <McpList servers={capabilities.mcpServers} />
          )}
          <NamedList
            label="Repositories"
            items={capabilities.repositories}
            keyOf={(repo) => `${repo.codeForge}:${repo.owner}/${repo.name}`}
            render={(repo) => (
              <>
                <code>{`${repo.owner}/${repo.name}`}</code>
                {repo.codeForge && ` · ${repo.codeForge}`}
                {repo.deferred && ' · resolved per run'}
              </>
            )}
          />
          <NamedList
            label="Runners"
            items={inventory.runners}
            keyOf={(runner) => runner.name}
            render={(runner) => (
              <>
                <strong>{runner.name}</strong>
                {` · ${runnerText(runner)}`}
                {runner.setupCommands.map((command, index) => (
                  <code key={index} className="open-factory__verbatim">
                    {command}
                  </code>
                ))}
              </>
            )}
          />
          <CloudIdentity providers={capabilities.cloudProviders} />
          <NamedList
            label="Webhooks"
            items={inventory.webhooks}
            keyOf={(webhook) => webhook.name}
            render={(webhook) => (
              <>
                <strong>{webhook.name}</strong>
                {` · ${webhook.authMode} · secret `}
                <code>{webhook.secretName}</code>
                {!webhook.enabled && ' · disabled'}
              </>
            )}
          />
          <p className="open-factory__muted">
            Station lists secret names without looking up their values.
          </p>
        </div>
      </Folded>
    </>
  );
}

/** Everything an inspection found, as text. */
export function ProjectOpenFactoryInventory({
  inventory,
}: {
  inventory: InventoryView;
}) {
  const blueprint = inventory.blueprint;
  return (
    <>
      <Group title="Workflow">
        {!blueprint ? (
          <p className="open-factory__muted">
            This factory omits the blueprint.
          </p>
        ) : blueprint.root ? (
          <ScopeView scope={blueprint.root} />
        ) : (
          <p className="open-factory__muted">
            {`Comes from ${blueprint.importReference ?? 'a shared blueprint'}, which Station does not fetch.`}
          </p>
        )}
        {blueprint?.hasUnresolvedImports && (
          <p className="open-factory__warning">
            Part of this workflow comes from a shared blueprint Station does not
            fetch.
          </p>
        )}
      </Group>
      {blueprint && blueprint.handoffs.length > 0 && (
        <Group title="Handoffs" count={blueprint.handoffs.length}>
          <ul className="open-factory__plain-list">
            {blueprint.handoffs.map((handoff) => (
              <li key={[...handoff.scopePath, handoff.stage].join('/')}>
                <strong>{workerText(handoff.from)}</strong>
                {' → '}
                <strong>{workerText(handoff.to)}</strong>
                {` for ${handoff.stage}`}
                {handoff.inputs && (
                  <span className="open-factory__muted">{` · gives ${handoff.inputs}`}</span>
                )}
                {handoff.outputs && (
                  <span className="open-factory__muted">{` · returns ${handoff.outputs}`}</span>
                )}
              </li>
            ))}
          </ul>
        </Group>
      )}
      <Group title="Workers" count={inventory.workers.length}>
        {inventory.workers.length === 0 ? (
          <p className="open-factory__muted">
            This factory lists no local workers.
          </p>
        ) : (
          <ul className="open-factory__cards">
            {inventory.workers.map((worker) => (
              <WorkerItem key={worker.name} worker={worker} />
            ))}
          </ul>
        )}
      </Group>
      {inventory.automations.length > 0 && (
        <Group title="Triggers" count={inventory.automations.length}>
          <ul className="open-factory__cards">
            {inventory.automations.map((automation) => (
              <AutomationItem key={automation.name} automation={automation} />
            ))}
          </ul>
        </Group>
      )}
      {inventory.scorers.length + inventory.benchmarks.length > 0 && (
        <Group
          title="Evaluation"
          count={inventory.scorers.length + inventory.benchmarks.length}
        >
          <ul className="open-factory__plain-list">
            {inventory.scorers.map((scorer) => (
              <li key={`scorer:${scorer.name}`}>
                <strong>{scorer.name}</strong>
                {` · scorer · passes at ${scorer.passingScore} · samples ${Math.round(scorer.samplingRate * 100)}%`}
              </li>
            ))}
            {inventory.benchmarks.map((suite) => (
              <li key={`benchmark:${suite.name}`}>
                <strong>{suite.name}</strong>
                {` · benchmark · ${plural(suite.tasks, 'task')} · ${plural(suite.configurations.length, 'configuration')}`}
              </li>
            ))}
          </ul>
        </Group>
      )}
      <Group title="Requested access">
        <AccessSummary inventory={inventory} />
      </Group>
      {inventory.rejectedFiles.length > 0 && (
        <Group title="Left out" count={inventory.rejectedFiles.length}>
          <ul className="open-factory__plain-list">
            {inventory.rejectedFiles.map((entry) => (
              <li key={entry.file}>
                <code>{entry.file}</code>
                <span className="open-factory__muted">{` · ${entry.kind}`}</span>
              </li>
            ))}
          </ul>
        </Group>
      )}
    </>
  );
}
