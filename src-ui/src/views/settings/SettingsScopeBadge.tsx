import { Tag } from '../../components/Tag';
import { useLocale } from '../../i18n/LocaleContext';
import { formatSettingsMessage } from './settings-catalog';

const SCOPES = {
  account: { label: 'accountLabel', description: 'accountHint' },
  device: { label: 'deviceLabel', description: 'deviceHint' },
  station: { label: null, description: 'stationHint' },
} as const;

export function SettingsScopeBadge({
  scope,
  label,
  description,
}: {
  scope: keyof typeof SCOPES;
  label?: string;
  description?: string;
}) {
  const locale = useLocale();
  const keys = SCOPES[scope];
  return (
    <span
      {...(label ? {} : locale.textProps)}
      title={description ?? formatSettingsMessage(keys.description, locale)}
    >
      <Tag>
        {label ??
          (keys.label ? formatSettingsMessage(keys.label, locale) : 'Station')}
      </Tag>
    </span>
  );
}
