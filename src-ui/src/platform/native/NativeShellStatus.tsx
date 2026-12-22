import { useEffect } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import { needsYouAttentionTotal } from '../../utils/attention';
import { usePlatformProfile } from '../PlatformProfileContext';
import { isMainDesktopWindow } from './mainWindow';
import commands from './nativeCommandContract.json';
import { invokeTauri } from './tauriInvoke';

// Serialize writes across account changes, including the last clear on logout.
// A slow update must never overwrite the next Station's badge.
let writes = Promise.resolve();
function publish(command: typeof commands.badge, value: number | boolean) {
  writes = writes
    .then(async () => {
      const reply = await invokeTauri<unknown>(command.name, {
        [command.keys[0]]: value,
      });
      if (reply !== null) throw new Error('Unexpected native response');
    })
    .catch(() =>
      console.warn('Station could not update the native status indicator.'),
    );
}

function AttentionBadge() {
  const authority = useHostRequestAuthorityScope();
  const { query, attention } = useScopedAttention(authority);
  const count =
    query.isError || query.isPlaceholderData
      ? 0
      : needsYouAttentionTotal(attention);
  useEffect(() => publish(commands.badge, count), [count]);
  useEffect(() => () => publish(commands.badge, 0), []);
  return null;
}

/** Linux: tray clicks open Station and hovering shows pending local requests. */
function LinuxTrayActions() {
  useEffect(() => {
    publish(commands.tray, true);
    return () => publish(commands.tray, false);
  }, []);
  return null;
}

/**
 * The iPhone app icon badge (the active Station's Needs you count) and the
 * Linux tray's click and tooltip actions.
 */
export function NativeShellStatus() {
  const { isTauri, target } = usePlatformProfile();
  if (
    !isTauri ||
    (target !== 'ios' && target !== 'linux') ||
    !isMainDesktopWindow()
  )
    return null;
  return target === 'ios' ? <AttentionBadge /> : <LinuxTrayActions />;
}
