import { Tag } from '../../components/Tag';
import { useUiLabels } from '../../i18n/UiMessages';

const SCOPES = {
  account: {
    label: 'Account',
    description: 'Saved to your account on this Station.',
  },
  device: { label: 'This device', description: 'Saved only on this device.' },
  station: { label: 'Station', description: 'Saved on the connected Station.' },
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
  const text = useUiLabels();
  return (
    <span title={description ?? text(SCOPES[scope].description)}>
      <Tag>{label ?? text(SCOPES[scope].label)}</Tag>
    </span>
  );
}
