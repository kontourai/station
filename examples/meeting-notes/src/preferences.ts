import { usePluginSettingsQuery } from '@kontourai/station-sdk';
import { name } from '../plugin.json';

export function useMeetingPreferences() {
  const settings = usePluginSettingsQuery(name, { refetchInterval: 30_000 });
  const values = settings.isError ? undefined : settings.data?.values;
  const teamTemplate = values?.summaryTemplate;
  return {
    assistant: values?.meetingAssistant === true,
    teamTemplate:
      typeof teamTemplate === 'string'
        ? teamTemplate.trim().slice(0, 1200)
        : '',
  };
}
