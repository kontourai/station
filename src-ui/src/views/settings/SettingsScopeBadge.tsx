import { Tag } from '../../components/Tag';

const SCOPES = {
  account: {
    label: 'Account',
    description: 'Saved to your account on this Station.',
  },
  device: { label: 'This device', description: 'Saved only on this device.' },
  project: { label: 'Project', description: 'Saved for this project.' },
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
  return (
    <span title={description ?? SCOPES[scope].description}>
      <Tag>{label ?? SCOPES[scope].label}</Tag>
    </span>
  );
}
