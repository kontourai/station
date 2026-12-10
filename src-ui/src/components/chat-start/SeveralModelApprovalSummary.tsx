import { type ApprovalSources, useStartApproval } from './StartApprovalSummary';

export function SeveralModelApprovalSummary({
  models,
  ...sources
}: ApprovalSources & {
  models: readonly { label: string; agentSlug: string }[];
}) {
  const approvalFor = useStartApproval(sources);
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
