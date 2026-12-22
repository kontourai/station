import { ACCOUNT_PREFERENCE_KEYS } from '@kontourai/station-contracts/account-preferences';
import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { type ComponentProps, useContext } from 'react';
import { Button } from '../../components/Button';
import { PageRow } from '../../components/PageRow';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useLocale } from '../../i18n/LocaleContext';
import { SettingsScopeBadge } from './SettingsScopeBadge';
import { SettingsRowMatches } from './SettingsSection';
import {
  localizedSettingsTargetLabel,
  SETTINGS_CATALOG,
  type SettingsCatalogEntry,
} from './settings-catalog';

function preferenceBadge(
  entry: SettingsCatalogEntry | undefined,
  status: ReturnType<typeof useAccountPreferences>['status'],
) {
  if (!entry || entry.section === 'account-preferences') return null;
  if (entry.scope === 'device') return <SettingsScopeBadge scope="device" />;
  if (entry.scope !== 'account') return null;
  switch (status) {
    case 'loading':
      return (
        <SettingsScopeBadge
          scope="account"
          label="Account loading"
          description="Account preferences are loading."
        />
      );
    case 'error':
      return (
        <SettingsScopeBadge
          scope="account"
          label="Account unavailable"
          description="Couldn't load your account preferences."
        />
      );
    default:
      return <SettingsScopeBadge scope={status} />;
  }
}

export function SettingsPageRow({
  resetHandledByControl = false,
  ...props
}: ComponentProps<typeof PageRow> & { resetHandledByControl?: boolean }) {
  const locale = useLocale();
  const account = useAccountPreferences();
  const matches = useContext(SettingsRowMatches);
  const entry = SETTINGS_CATALOG.find(
    (row) => row.id === props['data-catalog-id'],
  );
  if (matches && entry && !matches.includes(entry)) return null;
  const key = ACCOUNT_PREFERENCE_KEYS.find((candidate) =>
    entry?.configKeys?.includes(candidate),
  );
  const hasAccountValue =
    key !== undefined && Object.hasOwn(account.data?.values ?? {}, key);
  const isAnswerDelivery = entry?.id === 'smooth-answer-reveal';
  const canReset =
    !resetHandledByControl &&
    DEVICE_SETTINGS_REGISTRY.find((definition) => definition.key === key)
      ?.descriptor.kind !== 'boolean' &&
    (hasAccountValue ||
      (isAnswerDelivery &&
        (account.data?.values.smoothReveal !== undefined ||
          account.data?.values.bufferedDelivery !== undefined)));
  const title = entry && localizedSettingsTargetLabel(entry.id, locale);
  const badge = preferenceBadge(entry, account.status);
  return (
    <PageRow
      {...props}
      title={
        entry && props.title === entry.title && locale.translation ? (
          <span {...locale.textProps}>{title}</span>
        ) : (
          props.title
        )
      }
      statusPlacement="label"
      control={
        account.status === 'account' && canReset ? (
          <div className="settings__row-controls">
            {props.control}
            <Button
              {...locale.textProps}
              size="sm"
              variant="ghost"
              tone="link"
              disabled={account.saving}
              aria-label={locale.message('settings.resetPreference', {
                target: title ?? String(key),
              })}
              title={locale.ui('Reset this preference to its default.')}
              onClick={() =>
                account.save(
                  key
                    ? { [key]: null }
                    : { smoothReveal: null, bufferedDelivery: null },
                )
              }
            >
              {locale.ui('Reset')}
            </Button>
          </div>
        ) : (
          props.control
        )
      }
      status={
        badge ? (
          <>
            {props.status}
            {badge}
          </>
        ) : (
          props.status
        )
      }
    />
  );
}
