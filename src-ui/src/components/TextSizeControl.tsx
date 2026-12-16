import {
  TEXT_SIZE_DEFAULT,
  TEXT_SIZE_STEPS,
} from '@kontourai/station-contracts/device-settings';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../contexts/DeviceSettingsContext';
import { resolveTextSize } from '../lib/font-preferences';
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
  return (
    <Button variant="ghost" size="sm" aria-label={label} onClick={onClick}>
      Reset
    </Button>
  );
}

const sizes = TEXT_SIZE_STEPS.map((value) => ({ value, label: `${value}%` }));

export function TextSizeControl() {
  const size = resolveTextSize(useDeviceSettings().textSize);
  const { setDeviceSetting } = useDeviceSettingsActions();
  const setSize = (value: number) => setDeviceSetting('textSize', value);
  return (
    <div className="appearance-field">
      <SegmentedChoice
        name="appearance-text-size"
        label="Text size"
        options={sizes}
        value={size}
        onChange={setSize}
      />
      {size !== TEXT_SIZE_DEFAULT && (
        <AppearanceResetButton
          label="Reset text size"
          onClick={() => setSize(TEXT_SIZE_DEFAULT)}
        />
      )}
    </div>
  );
}
