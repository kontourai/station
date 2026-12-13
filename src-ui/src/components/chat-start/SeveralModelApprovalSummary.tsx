import { useAgents } from '../../contexts/AgentsContext';
import { type ApprovalSources, useStartApproval } from './StartApprovalSummary';

type StartModel = { label: string; agentSlug: string };

export function SeveralModelStartNote({
  blocked,
  hasPrompt,
  mainModel,
  extraModels,
  approvalSources,
}: {
  blocked: boolean;
  hasPrompt: boolean;
  mainModel: StartModel;
  extraModels: readonly StartModel[];
  approvalSources: ApprovalSources;
}) {
  if (blocked) return 'Remove models that cannot use these permissions.';
  if (!hasPrompt) return 'Write a message to start these chats.';
  const models = [mainModel, ...extraModels];
  return (
    <>
      <span>
        {models
          .map(({ label }) => label)
          .filter(Boolean)
          .join(', ')}
      </span>
      <br />
      Station checks each worktree before the next start. Each chat bills
      separately.
      <SeveralModelApprovalSummary models={models} {...approvalSources} />
    </>
  );
}

function SeveralModelApprovalSummary({
  models,
  ...sources
}: ApprovalSources & {
  models: readonly StartModel[];
}) {
  const agents = useAgents();
  const approvalFor = useStartApproval(sources, agents);
  const permissions = models.map(({ label, agentSlug }) => {
    const approval = approvalFor(agentSlug);
    return {
      model: label,
      mode: approval.supported ? approval.label : 'Engine default',
    };
  });
  if (
    new Set(permissions.map(({ mode }) => mode)).size < 2 &&
    !(sources.pick && permissions.some(({ mode }) => mode === 'Engine default'))
  )
    return null;
  return (
    <>
      {' '}
      Permissions ·{' '}
      {permissions.map(({ model, mode }) => `${model} (${mode})`).join(', ')}.
    </>
  );
}
