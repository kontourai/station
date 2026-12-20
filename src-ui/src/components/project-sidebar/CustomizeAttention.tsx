import { useLayoutEffect } from 'react';
import { APP_DESTINATION_REGISTRY } from '../../app-shell/destination-registry';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useConnectionSectionSignals } from '../../views/connections-hub/connection-section-signals';
import { CONNECTION_SECTIONS } from '../../views/connections-hub/connection-sections';

/**
 * Reports whether the quiet sidebar's Customize row carries its dot. Only
 * connection sections can raise it; this uses the same visible entries and
 * signals as Customize without loading its glyphs or reading list counts.
 * Its own chunk, loaded after the person's first view (`QuietFooter`): the
 * signals' reads and parsers are not part of what Home's first paint waits on.
 */
export default function CustomizeAttention({
  onChange,
}: {
  onChange: (needsAttention: boolean) => void;
}) {
  const entries = APP_DESTINATION_REGISTRY.getCustomizeNav(
    useSurfaceVisibilityFlags(),
  );
  const signals = useConnectionSectionSignals();
  const needsAttention = CONNECTION_SECTIONS.some(
    ({ id }) =>
      entries.some((entry) => entry.id === id) && signals.needsAttention(id),
  );
  useLayoutEffect(() => onChange(needsAttention), [onChange, needsAttention]);
  return null;
}
