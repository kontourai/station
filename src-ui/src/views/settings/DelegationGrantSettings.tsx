import './DelegationGrantSettings.css';
import { authenticatedFetch } from '@kontourai/station-sdk/client';
import { Empty, Field, Input, Textarea } from '@kontourai/ui/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { InfoTip } from '../../components/InfoTip';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { StatusChip } from '../../components/StatusChip';
import { ErrorState, SkeletonBlock } from '../../components/state';
import {
  type GrantAccess,
  type GrantAuthority,
  grantEndpoint,
  grantListQuery,
  useGrantAuthority,
} from '../../hooks/useGrantAuthority';
import { userFacingErrorMessage } from '../../utils/errorText';
import { StationUiError } from '../../utils/StationUiError';

interface GrantRow {
  id: string;
  access: GrantAccess;
  scope: { kind: string; conversationId?: string };
  agents: string[];
  models: string[];
  projects: string[];
  ownWorktree: boolean;
  network: { mode: string; allowedHosts?: string[] };
  expiry: { kind: string; seconds?: number };
  createdAt: number;
  createdBy: string;
  extraGitWritePaths: Record<string, string[]>;
  children: string[];
  highRiskGitWrites?: boolean;
}

export function useDelegationStatus(canRead: boolean) {
  const authority = useGrantAuthority();
  const grants = useQuery(
    grantListQuery<GrantRow>('delegation', canRead ? authority : undefined),
  );
  if (!canRead) return 'Owner only';
  if (!authority || grants.isError) return 'Unavailable';
  if (!grants.data) return <SkeletonBlock label="Reading delegation status" />;
  const count = grants.data.data.length;
  return count === 1 ? '1 active grant' : `${count} active grants`;
}

/**
 * Whether this Station has a delegation grant, so the Safety status lists
 * Delegation (2026-12-24). Grants give a Station's own child agents extra
 * checkout, network or full host access, so they matter on one Station too;
 * with none, Permissions offers one quiet line instead
 * ({@link DelegationGrantSettings}). Reads the same cached grant list as
 * {@link useDelegationStatus}.
 */
export function useDelegationGrantsShown(canRead: boolean): boolean {
  const authority = useGrantAuthority();
  const grants = useQuery(
    grantListQuery<GrantRow>('delegation', canRead ? authority : undefined),
  );
  return (grants.data?.data.length ?? 0) > 0;
}

export function DelegationGrantSettings() {
  const authority = useGrantAuthority();
  return authority ? (
    <GrantControls
      key={JSON.stringify([authority.apiBase, authority.authorityKey])}
      authority={authority}
    />
  ) : null;
}

/**
 * Delegation grants in Permissions. With none, one quiet line offers Add a
 * grant, which opens this section's add form; once a grant exists the full
 * section shows (2026-12-24). Developer tools play no part. The line stays
 * until Release 03's in-question access offer lands; then it can go.
 */
function GrantControls({ authority }: { authority: GrantAuthority }) {
  const id = useId();
  const accessId = `${id}-access`;
  const [adding, setAdding] = useState(false);
  const addForm = useRef<HTMLDetailsElement>(null);
  const [invalidPaths, setInvalidPaths] = useState(false);
  const [access, setAccess] = useState('confined');
  const [scope, setScope] = useState('project');
  const [expiry, setExpiry] = useState('parent-session');
  const [network, setNetwork] = useState('default');
  const client = useQueryClient();
  const list = grantListQuery<GrantRow>('delegation', authority);
  const endpoint = grantEndpoint(authority, 'delegation');
  const grants = useQuery({
    ...list,
    refetchInterval: 10_000,
  });
  // Add a grant on the quiet line opens the form and moves focus into it.
  useEffect(() => {
    const disclosure = addForm.current;
    if (!adding || !disclosure) return;
    disclosure.open = true;
    disclosure.ownerDocument.getElementById(accessId)?.focus();
  }, [adding, accessId]);
  const save = useMutation({
    mutationFn: async (
      change:
        | { id: string }
        | { values: NonNullable<ReturnType<typeof settings>> },
    ) => {
      const options =
        'id' in change
          ? { method: 'DELETE' }
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(change.values),
            };
      const result = await authenticatedFetch(
        'id' in change
          ? `${endpoint}/${encodeURIComponent(change.id)}`
          : endpoint,
        { ...options, requestScope: authority },
      );
      if (!result.ok) {
        const failure = await result.json().catch(() => null);
        if (
          result.status === 400 &&
          failure?.error ===
            'High-risk Git writes require separate operator confirmation.'
        ) {
          throw new StationUiError(
            'Remove the high-risk Git paths or confirm shared Git writes.',
          );
        }
        throw new Error(failure?.error ?? 'Unable to save delegation grant.');
      }
    },
    onSuccess: () => client.invalidateQueries({ queryKey: list.queryKey }),
  });

  // Nothing flashes in while the list loads: the line or the section follows.
  if (grants.isPending) return null;
  if (!adding && grants.data?.data.length === 0 && !grants.data.ignoredEntries)
    return (
      <PageRow
        label="Delegation"
        description="Give a delegated agent extra checkout, network or host access."
        control={
          <Button size="sm" onClick={() => setAdding(true)}>
            Add a grant
          </Button>
        }
      />
    );

  return (
    <PageSection
      headingAs="h5"
      className="page-section--embedded delegation-grants"
      bodyClassName="content-stack content-stack--sections"
      title={
        <>
          Delegation{' '}
          <InfoTip label="Delegation">
            Choose which agents can work in each project and what they can
            access.
          </InfoTip>
        </>
      }
    >
      {grants.isError && (
        <ErrorState
          title="Couldn't load delegation grants"
          description={userFacingErrorMessage(grants.error)}
          action={<Button onClick={() => void grants.refetch()}>Retry</Button>}
        />
      )}
      {Boolean(grants.data?.ignoredEntries) && (
        <p role="status">
          Station ignored unsigned or invalid grants. Recreate grants you still
          need from Settings.
        </p>
      )}
      {grants.data?.data.length === 0 && (
        <Empty variant="compact" label="Grants appear here once added" />
      )}
      {grants.data?.data.map((grant) => (
        <section key={grant.id} className="content-stack">
          <h4>
            {grant.access === 'full-access' ? 'Full access' : 'Confined coding'}{' '}
            · {grant.scope.kind}
          </h4>
          {grant.highRiskGitWrites && (
            <StatusChip tone="caution">High-risk Git writes</StatusChip>
          )}
          <dl>
            {grant.scope.conversationId && (
              <>
                <dt>Parent conversation</dt>
                <dd>{grant.scope.conversationId}</dd>
              </>
            )}
            <dt>Agents</dt>
            <dd>{grant.agents.join(', ') || 'None'}</dd>
            <dt>Models</dt>
            <dd>{grant.models.join(', ') || 'None'}</dd>
            <dt>Projects</dt>
            <dd>{grant.projects.join(', ') || 'None'}</dd>
            <dt>Network</dt>
            <dd>
              {grant.network.mode === 'default'
                ? "Open (Codex can't enforce an allowlist)"
                : grant.network.mode === 'open'
                  ? 'Open'
                  : 'Allowlist'}
              {grant.network.allowedHosts?.length
                ? ` · ${grant.network.allowedHosts.join(', ')}`
                : ''}
            </dd>
            <dt>Own worktree</dt>
            <dd>{grant.ownWorktree ? 'On' : 'Off'}</dd>
            {Object.entries(grant.extraGitWritePaths).map(
              ([project, paths]) => (
                <div key={project}>
                  <dt>Extra Git paths in {project}</dt>
                  <dd>{paths.join(', ')}</dd>
                </div>
              ),
            )}
            <dt>Expiry</dt>
            <dd>
              {grant.expiry.seconds
                ? new Date(
                    grant.createdAt + grant.expiry.seconds * 1000,
                  ).toLocaleString()
                : grant.expiry.kind === 'parent-session'
                  ? 'When the parent session ends'
                  : 'Until revoked'}
            </dd>
            <dt>Set by</dt>
            <dd>
              {grant.createdBy} · {new Date(grant.createdAt).toLocaleString()}
            </dd>
            <dt>Running children</dt>
            <dd>{grant.children.join(', ') || 'None'}</dd>
          </dl>
          <Button
            disabled={save.isPending}
            onClick={() => save.mutate({ id: grant.id })}
          >
            Revoke
          </Button>
        </section>
      ))}
      {grants.isSuccess && (
        <details ref={addForm} className="settings__subsection">
          <summary>Add a grant</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (save.isPending) return;
              const form = event.currentTarget;
              const values = settings(new FormData(form));
              if (!values) {
                setInvalidPaths(true);
                form.querySelector('textarea')?.focus();
                return;
              }
              save.mutate(
                { values },
                {
                  onSuccess: () => {
                    form.reset();
                    setAccess('confined');
                    setScope('project');
                    setNetwork('default');
                    setExpiry('parent-session');
                    const disclosure = form.closest('details');
                    if (disclosure?.open) {
                      const restoreFocus =
                        form.contains(document.activeElement) ||
                        document.activeElement === document.body;
                      disclosure.open = false;
                      if (restoreFocus)
                        disclosure.querySelector('summary')?.focus();
                    }
                  },
                },
              );
            }}
          >
            <fieldset
              aria-label="Add a grant"
              className="content-stack"
              disabled={save.isPending}
            >
              <GrantChoice
                fieldId={accessId}
                name="access"
                label="Access"
                value={access}
                options={ACCESS_CHOICES}
                onChange={setAccess}
              />
              <GrantChoice
                fieldId={`${id}-scope`}
                name="scope"
                label="Scope"
                value={scope}
                options={SCOPE_CHOICES}
                onChange={setScope}
              />
              {scope === 'conversation' && (
                <Field
                  htmlFor={`${id}-parent`}
                  label="Parent conversation ID"
                  required
                >
                  <Input id={`${id}-parent`} name="conversationId" required />
                </Field>
              )}
              <p>
                Enter at least one name in each list. Separate names with
                commas.
              </p>
              {(
                [
                  ['agents', 'Agents'],
                  ['models', 'Models'],
                  ['projects', 'Projects'],
                ] as const
              ).map(([name, label]) => (
                <Field
                  key={name}
                  htmlFor={`${id}-${name}`}
                  label={label}
                  required
                >
                  <Input
                    id={`${id}-${name}`}
                    name={name}
                    required
                    pattern=".*[^,\s].*"
                    title="Enter at least one name."
                  />
                </Field>
              ))}
              <GrantChoice
                fieldId={`${id}-network`}
                name="network"
                label="Network"
                value={network}
                options={NETWORK_CHOICES}
                onChange={setNetwork}
              />
              {network === 'allowlist' && (
                <Field
                  htmlFor={`${id}-hosts`}
                  label="Allowed hosts, comma-separated"
                >
                  <Input id={`${id}-hosts`} name="allowedHosts" />
                </Field>
              )}
              <label className="checkbox-field">
                <input
                  className="checkbox"
                  type="checkbox"
                  name="ownWorktree"
                  defaultChecked
                />
                <span className="checkbox-field__label">Own worktree</span>
              </label>
              <Field
                htmlFor={`${id}-paths`}
                label="Extra Git paths by project (JSON map)"
                error={
                  invalidPaths && (
                    <span id={`${id}-paths-error`}>
                      Enter a JSON object that lists Git paths for each project.
                    </span>
                  )
                }
              >
                <Textarea
                  id={`${id}-paths`}
                  name="extraGitWritePaths"
                  placeholder='{"project":["hooks"]}'
                  invalid={invalidPaths}
                  aria-describedby={
                    invalidPaths ? `${id}-paths-error` : undefined
                  }
                  onChange={() => setInvalidPaths(false)}
                />
              </Field>
              <label className="checkbox-field">
                <input
                  className="checkbox"
                  type="checkbox"
                  name="highRiskGitWritesConfirmed"
                />
                <span className="checkbox-field__label">
                  I confirm shared Git writes. Changes to hooks or config can
                  run code as me on my next Git command.
                </span>
              </label>
              <GrantChoice
                fieldId={`${id}-expiry`}
                name="expiry"
                label="Expiry"
                value={expiry}
                options={EXPIRY_CHOICES}
                onChange={setExpiry}
              />
              {expiry === 'duration' && (
                <Field
                  htmlFor={`${id}-duration`}
                  label="Duration in minutes"
                  required
                >
                  <Input
                    id={`${id}-duration`}
                    name="duration"
                    type="number"
                    min="1"
                    max="525600"
                    required
                  />
                </Field>
              )}
              <Button type="submit" variant="primary">
                Add grant
              </Button>
            </fieldset>
          </form>
        </details>
      )}
      {save.isError && (
        <ErrorState
          title="Unable to save delegation grant"
          description={userFacingErrorMessage(save.error)}
        />
      )}
    </PageSection>
  );
}

const ACCESS_CHOICES = [
  { id: 'confined', label: 'Confined coding' },
  { id: 'full-access', label: 'Full access' },
];
const SCOPE_CHOICES = [
  { id: 'project', label: 'Project' },
  { id: 'station', label: 'Station' },
  { id: 'conversation', label: 'Parent conversation' },
];
const NETWORK_CHOICES = [
  { id: 'default', label: 'Engine default' },
  { id: 'open', label: 'Open' },
  { id: 'allowlist', label: 'Allowlist' },
];
const EXPIRY_CHOICES = [
  { id: 'parent-session', label: 'Parent session ends' },
  { id: 'duration', label: 'After a duration' },
  { id: 'revoked', label: 'Until revoked' },
];

/** The form reads its values by name, so the choice carries one. */
function GrantChoice({
  name,
  ...choice
}: {
  fieldId: string;
  name: string;
  label: string;
  value: string;
  options: readonly { id: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Field htmlFor={choice.fieldId} label={choice.label}>
      <ChoiceMenu {...choice} />
      <input type="hidden" name={name} value={choice.value} />
    </Field>
  );
}

function settings(fields: FormData) {
  const field = (key: string) => String(fields.get(key) ?? '');
  const list = (key: string) =>
    field(key)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
  let extraGitWritePaths: unknown;
  try {
    extraGitWritePaths = JSON.parse(field('extraGitWritePaths').trim() || '{}');
  } catch {
    return;
  }
  if (
    !extraGitWritePaths ||
    typeof extraGitWritePaths !== 'object' ||
    Array.isArray(extraGitWritePaths) ||
    Object.values(extraGitWritePaths).some(
      (paths) =>
        !Array.isArray(paths) || paths.some((path) => typeof path !== 'string'),
    )
  )
    return;
  const scope = field('scope');
  const expiry = field('expiry');
  const mode = field('network');
  return {
    access: field('access'),
    scope:
      scope === 'conversation'
        ? { kind: scope, conversationId: field('conversationId') }
        : { kind: scope },
    agents: list('agents'),
    models: list('models'),
    projects: list('projects'),
    ownWorktree: fields.has('ownWorktree'),
    network:
      mode === 'allowlist'
        ? { mode, allowedHosts: list('allowedHosts') }
        : { mode },
    expiry:
      expiry === 'duration'
        ? { kind: expiry, seconds: Number(field('duration')) * 60 }
        : { kind: expiry },
    highRiskGitWritesConfirmed: fields.has('highRiskGitWritesConfirmed'),
    extraGitWritePaths,
  };
}
