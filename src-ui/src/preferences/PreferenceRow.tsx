import type { ReactNode } from 'react';
import { Button } from '../components/Button';
import { PageRow } from '../components/PageRow';
import { WriteOutcome } from '../components/WriteOutcome';
import type { WriteState } from '../hooks/useConfirmedWrite';
import { resolveDensity, resolveMotion } from '../lib/display-preferences';
import { SettingsPageRow } from '../views/settings/SettingsPageRow';
import { SettingsScopeBadge } from '../views/settings/SettingsScopeBadge';
import { settingsRow } from '../views/settings/settings-catalog';
import { useNotificationPreference } from './adapters/notification-preferences';
import { useStationConfigPreference } from './adapters/station-config';
import { preferenceDescriptor } from './descriptors';
import type {
  PreferenceDescriptor,
  PreferenceStorage,
} from './preference-descriptor';
import { PreferenceControl } from './preference-widgets';
import { usePreference } from './usePreference';

type RowProps = {
  id: string;
  presentation?: 'settings' | 'appearance' | 'preference';
  control?: ReactNode;
  render?: (preference: {
    title: string;
    value: unknown;
    write: (value: unknown) => void;
  }) => ReactNode;
};

export function PreferenceRow(props: RowProps) {
  const descriptor = preferenceDescriptor(props.id);
  const { storage } = descriptor;
  if (storage.adapter === 'station-config')
    return <StationPreferenceRow descriptor={descriptor} storage={storage} />;
  if (storage.adapter === 'notification-preferences')
    return (
      props.control ?? (
        <NotificationPreferenceRow descriptor={descriptor} storage={storage} />
      )
    );
  if (storage.adapter === 'none') return props.control ?? null;
  return (
    <StoredPreferenceRow {...props} descriptor={descriptor} storage={storage} />
  );
}

function StoredPreferenceRow({
  descriptor,
  storage,
  presentation = 'preference',
  control: suppliedControl,
  render,
}: RowProps & {
  descriptor: PreferenceDescriptor;
  storage: Extract<PreferenceStorage, { adapter: 'device' | 'account' }>;
}) {
  const confirmed = presentation === 'preference' && !render;
  const preference = usePreference(descriptor, storage, confirmed);
  const { id, label, help, control } = descriptor;
  if (render)
    return render({
      title: descriptor.legacyCatalog?.title ?? label,
      value: preference.value,
      write: preference.write,
    });

  const row = settingsRow(id);
  const value =
    id === 'density'
      ? resolveDensity(preference.value)
      : id === 'motion'
        ? resolveMotion(preference.value)
        : preference.value;
  const widget = suppliedControl ?? (
    <PreferenceControl
      control={control}
      label={label}
      name={
        presentation === 'appearance'
          ? `appearance-${id === 'chat-answer-width' ? 'answer-width' : id}`
          : `preference-${id}`
      }
      value={value}
      disabled={preference.disabled}
      onChange={preference.write}
    />
  );
  if (presentation === 'settings')
    return <SettingsPageRow {...row} description={help} control={widget} />;
  if (presentation === 'appearance')
    return id === 'chat-answer-width' ? (
      <PageRow title={label} description={help}>
        {widget}
      </PageRow>
    ) : (
      <PageRow title={label} description={help} control={widget} />
    );

  return (
    <PreferenceChrome
      descriptor={descriptor}
      preference={preference}
      widget={widget}
    />
  );
}

function StationPreferenceRow({
  descriptor,
  storage,
}: {
  descriptor: PreferenceDescriptor;
  storage: Extract<PreferenceStorage, { adapter: 'station-config' }>;
}) {
  return (
    <RemotePreferenceRow
      descriptor={descriptor}
      preference={useStationConfigPreference(storage.key)}
    />
  );
}

function NotificationPreferenceRow({
  descriptor,
  storage,
}: {
  descriptor: PreferenceDescriptor;
  storage: Extract<PreferenceStorage, { adapter: 'notification-preferences' }>;
}) {
  return (
    <RemotePreferenceRow
      descriptor={descriptor}
      preference={useNotificationPreference(storage.field)}
    />
  );
}

type RowPreference = {
  value: unknown;
  isDefault: boolean;
  disabled: boolean;
  status?: string;
  writeState: WriteState;
  check?: () => void;
  write: (value: unknown) => void;
  reset: () => void;
};

function RemotePreferenceRow({
  descriptor,
  preference,
}: {
  descriptor: PreferenceDescriptor;
  preference: RowPreference;
}) {
  return (
    <PreferenceChrome
      descriptor={descriptor}
      preference={preference}
      widget={
        <PreferenceControl
          control={descriptor.control}
          label={descriptor.label}
          name={`preference-${descriptor.id}`}
          value={preference.value}
          disabled={preference.disabled}
          onChange={preference.write}
        />
      }
    />
  );
}

function PreferenceChrome({
  descriptor,
  preference,
  widget,
}: {
  descriptor: PreferenceDescriptor;
  preference: RowPreference;
  widget: ReactNode;
}) {
  const { id, label, help } = descriptor;
  const row = settingsRow(id);
  const canReset =
    !preference.isDefault && (descriptor.reset ?? 'row') === 'row';
  const accountScope =
    descriptor.scope === 'account' && preference.status === 'device'
      ? 'device'
      : descriptor.scope;
  return (
    <PageRow
      {...row}
      title={label}
      description={help}
      statusPlacement="label"
      status={<SettingsScopeBadge scope={accountScope} />}
      outcome={
        preference.writeState.kind !== 'idle' && (
          <WriteOutcome
            state={preference.writeState}
            onCheck={preference.check}
          />
        )
      }
      control={
        canReset ? (
          <div className="settings__row-controls">
            {widget}
            <Button
              size="sm"
              variant="ghost"
              tone="link"
              disabled={preference.disabled}
              aria-label={`Reset ${label} to default`}
              onClick={preference.reset}
            >
              Reset
            </Button>
          </div>
        ) : (
          widget
        )
      }
    />
  );
}
