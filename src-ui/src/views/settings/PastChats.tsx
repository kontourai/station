import { useGlobalKnowledgeStatusQuery } from '@kontourai/station-sdk';
import { InfoTip } from '../../components/InfoTip';
import { Toggle } from '../../components/Toggle';
import { SettingsPageRow } from './SettingsPageRow';
import { settingsRow } from './settings-catalog';

export function PastChats({
  optedOut,
  value,
  disabled,
  change,
}: {
  optedOut: boolean;
  value?: string;
  disabled?: boolean;
  change: (destination: string | undefined) => void;
}) {
  const { data, isError } = useGlobalKnowledgeStatusQuery({
    refetchOnMount: 'always',
    refetchInterval: 30000,
  });
  const model = data?.embedding;
  const agreement = data?.automaticSearch?.destination;
  const row = settingsRow('knowledge-conversation-history');
  if (!data || isError || !data.automaticSearch)
    return (
      <SettingsPageRow
        {...row}
        description={isError ? 'Couldn’t check the search model.' : undefined}
      />
    );
  const status =
    data.automaticSearch.notice ??
    (data.automaticSearch.added
      ? 'Still adding past chats. The first run can take a few hours.'
      : '');
  if (optedOut)
    return (
      <SettingsPageRow
        {...row}
        description={`Past chats stay out of search because you turned this off. ${status}`.trim()}
      />
    );
  if (!model || model.runsHere)
    return (
      <SettingsPageRow
        {...row}
        description={`Agents can find past chats you can open. ${status}`.trim()}
      />
    );
  const where = model.destinationLabel || model.name;
  if (!data.automaticSearch.canChange)
    return (
      <SettingsPageRow
        {...row}
        description={`Sending past chats to ${where} for search is ${data.automaticSearch.enabled ? 'on' : 'off'}. This Station’s owner decides.`}
      />
    );
  return (
    <SettingsPageRow
      {...row}
      description={
        <>
          Send all past chat messages on this Station, and what people and
          agents search for, to {where}. Station can’t take back text already
          sent.{' '}
          <InfoTip label="past chat search">
            Turning this off stops new sends of past chats and removes them from
            the local index. The provider decides what it keeps.
          </InfoTip>{' '}
          {status}
        </>
      }
      control={
        <Toggle
          label={row.title}
          checked={!!agreement && value === agreement}
          disabled={disabled || !agreement}
          onChange={(enabled) => change(enabled ? agreement : undefined)}
        />
      }
    />
  );
}
