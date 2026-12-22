import {
  TEXT_SIZE_DEFAULT,
  TEXT_SIZE_STEPS,
} from '@kontourai/station-contracts/device-settings';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../contexts/DeviceSettingsContext';
import { useLocale } from '../i18n/LocaleContext';
import { resolveTextSize } from '../lib/font-preferences';
import {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
} from '../views/settings/settings-catalog';
import { Button } from './Button';
import { SegmentedChoice } from './SegmentedChoice';
import './TextAppearanceRows.css';

export function AppearanceResetButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  const locale = useLocale();
  return (
    <Button
      {...locale.textProps}
      variant="ghost"
      size="sm"
      aria-label={label}
      onClick={onClick}
    >
      {formatSettingsMessage('reset', locale)}
    </Button>
  );
}

export function TextSizeControl() {
  const locale = useLocale();
  const sizes = TEXT_SIZE_STEPS.map((value) => ({
    value,
    label: locale.formatNumber(value / 100, { style: 'percent' }),
  }));
  const size = resolveTextSize(useDeviceSettings().textSize);
  const { setDeviceSetting } = useDeviceSettingsActions();
  const setSize = (value: number) => setDeviceSetting('textSize', value);
  return (
    <div {...locale.textProps} className="appearance-field">
      <SegmentedChoice
        name="appearance-text-size"
        label={localizedSettingsTargetLabel('text-size', locale)}
        options={sizes}
        value={size}
        onChange={setSize}
      />
      {size !== TEXT_SIZE_DEFAULT && (
        <AppearanceResetButton
          label={formatSettingsMessage('resetTextSize', locale)}
          onClick={() => setSize(TEXT_SIZE_DEFAULT)}
        />
      )}
    </div>
  );
}
