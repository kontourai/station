import { useConnections } from '@kontourai/station-connect';
import { useEffect, useState } from 'react';
import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import {
  deviceBinding,
  isRemembered,
  rememberDevice,
} from '../lib/remembered-device';
import { PageRow } from './PageRow';
import { Toggle } from './Toggle';

export function RememberDevice({
  onSaving,
}: {
  onSaving?: (saving: boolean) => void;
}) {
  const connections = useConnections();
  const preview = useDeveloperFeatures().stationRoutes;
  const target = preview ? deviceBinding(connections) : undefined;
  if (!target?.evidence.credential) return null;
  return (
    <DeviceChoice
      key={target.binding}
      binding={target.binding}
      onSaving={onSaving}
    />
  );
}

function DeviceChoice({
  binding,
  onSaving,
}: {
  binding: string;
  onSaving?: (saving: boolean) => void;
}) {
  const connections = useConnections();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void isRemembered(binding)
      .then((value) => {
        if (live) setChecked(value);
      })
      .catch(() => {
        if (live)
          setError(
            'Browser storage is unavailable. You can still use this tab.',
          );
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [binding]);
  async function change(enabled: boolean) {
    setBusy(true);
    onSaving?.(true);
    setError('');
    try {
      await rememberDevice(connections, enabled);
      setChecked(enabled);
    } catch {
      setError(
        enabled
          ? 'Couldn’t remember this device. You can still use this tab.'
          : 'Couldn’t forget this device. Try again or clear site data.',
      );
    } finally {
      setBusy(false);
      onSaving?.(false);
    }
  }
  return (
    <PageRow
      title="Remember this device"
      description={
        error ? (
          <span role="status">{error}</span>
        ) : checked ? (
          'New tabs can open Station for 30 days. Turn off to forget this sign-in.'
        ) : (
          'Stay signed in for 30 days. Only use this on a private device.'
        )
      }
      control={
        <Toggle
          label="Remember this device"
          disabled={busy}
          checked={checked}
          onChange={change}
        />
      }
    />
  );
}
