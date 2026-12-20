import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';

const loadActions = () => import('./DeviceAccessProposalActions');

const undecidableNote = (
  <p>Open the chat on this Station to decide the device access request.</p>
);

export function DeviceAccessProposalCard({ id }: { id: string }) {
  const connection = useOptionalConversationConnection();
  const scope = connection?.requestScope;
  // Only the chat open on this Station decides; the lazy card says so in its
  // frame otherwise (the frame stays out of the transcript's own chunk).
  const decidable =
    scope?.isCurrent() &&
    !connection?.record?.readOnly &&
    connection?.station?.isCurrent() !== false
      ? scope
      : undefined;
  return (
    <LazyBoundary
      key={decidable?.authorityKey ?? 'undecidable'}
      load={loadActions}
      pending={
        decidable ? (
          <SkeletonBlock label="Loading device access request" count={1} />
        ) : (
          undecidableNote
        )
      }
      // The sentence stays readable if the card's chunk cannot load.
      unavailable={decidable ? undefined : () => undecidableNote}
      componentProps={{ scope: decidable, id }}
    />
  );
}
