import { useProjectAccess } from '@kontourai/station-sdk/project-access';
import type { ComponentProps } from 'react';
import { SectionNavigation } from '../../components/SectionNavigation';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useResolvedProjectChatDefault } from '../../hooks/useResolvedProjectChatDefault';
import { approvalModeLabel } from '../../utils/approvalMode';
import { modelIdentityLabel } from '../../utils/modelCapabilities';
import type { ProjectForm } from './types';

export function ProjectSettingsPhoneNav({
  slug,
  shared,
  form,
  items,
  ...navigation
}: ComponentProps<typeof SectionNavigation> & {
  slug: string;
  shared: boolean;
  form: ProjectForm;
}) {
  const authority = useHostRequestAuthorityScope();
  const defaults = useResolvedProjectChatDefault(slug, form.defaultAgent);
  const access = useProjectAccess(
    slug,
    shared ? (authority ?? undefined) : undefined,
  );
  const people = access.query.data?.members.filter(
    (member) => member.status === 'active',
  ).length;
  const values: Record<string, string | undefined> = {
    'chat-defaults': [
      defaults.engineLabel ?? defaults.agent?.name,
      form.defaultModelSelection === 'last-used'
        ? 'Last model picked'
        : form.defaultModel
          ? modelIdentityLabel(form.defaultModel, defaults.models)
          : defaults.modelLabel,
      form.defaultApprovalModeSelection === 'last-used'
        ? 'Last approval mode picked'
        : form.defaultApprovalMode === 'inherit'
          ? 'Station default'
          : approvalModeLabel(form.defaultApprovalMode),
    ]
      .filter(Boolean)
      .join(' · '),
    people:
      people === undefined
        ? undefined
        : `${people} ${people === 1 ? 'person' : 'people'}`,
  };
  return (
    <SectionNavigation
      {...navigation}
      items={items.map((item) => ({
        ...item,
        value: values[item.key] ?? item.value,
      }))}
      phonePresentation="list"
    />
  );
}
