import { Select } from '@kontourai/ui/react';
import { useId } from 'react';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { toastStore } from '../../contexts/ToastContext';
import {
  type FeatureSettings,
  useFeatureSettings,
} from '../../hooks/useFeatureSettings';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';

export function ToastSettings() {
  const id = useId();
  const { navigate } = useNavigationActions();
  const { settings, update } = useFeatureSettings();
  return (
    <fieldset className="settings__notification-sounds">
      <legend>In-app alerts on this device</legend>
      <div className="settings__notification-delivery">
        <label htmlFor={id} className="settings__notification-field">
          <span>Show alerts</span>
          <Select
            id={id}
            value={settings.toastMode ?? 'all'}
            onChange={(event) =>
              update({
                toastMode: event.currentTarget
                  .value as FeatureSettings['toastMode'],
              })
            }
          >
            <option value="all">All</option>
            <option value="important">Important only</option>
            <option value="quiet">Quiet</option>
          </Select>
        </label>
        <p className="settings__notification-sounds-help">
          Important alerts include failures and requests. Quiet keeps approvals
          and Undo.
        </p>
        <Checkbox
          checked={settings.toastAnimations ?? false}
          onChange={(toastAnimations) => update({ toastAnimations })}
        >
          Animate alerts and celebrate successes
        </Checkbox>
        <p className="settings__notification-sounds-help">
          Reduced motion always takes priority.
        </p>
        <Button
          size="sm"
          variant="secondary"
          disabled={settings.toastMode === 'quiet'}
          onClick={() =>
            toastStore.upsert({
              dedupeKey: 'settings-alert-preview',
              message: 'Your alerts are ready',
              tone: 'success',
              actions: [
                {
                  label: 'Open notifications',
                  opensDestination: true,
                  onClick: () => navigate('/notifications'),
                },
              ],
            })
          }
        >
          Try an alert
        </Button>
      </div>
    </fieldset>
  );
}
