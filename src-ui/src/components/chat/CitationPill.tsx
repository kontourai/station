import { useEffect, useSyncExternalStore } from 'react';
import { useLocale } from '../../i18n/LocaleContext';
import { Button } from '../Button';

interface PillOffer {
  pending: boolean;
  disabled: boolean;
  /** The press began: keep the selection it was offered for. */
  press: () => void;
  release: () => void;
  activate: () => void;
}

let offer: PillOffer | null = null;
let hosts = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};

/**
 * What the phone-browser "Cite selection" pill offers. The transcript's
 * selection toolbar sets it; the pill renders where the conversation puts
 * it, above the composer and clear of the OS selection menu.
 */
export const citationPillStore = {
  offer(next: PillOffer | null): void {
    offer = next;
    emit();
  },
  get: (): PillOffer | null => offer,
  /** Whether a pill is mounted to show an offer. */
  hasHost: (): boolean => hosts > 0,
  addHost(): () => void {
    hosts += 1;
    emit();
    return () => {
      hosts -= 1;
      emit();
    };
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function CitationPill() {
  const { message, textProps } = useLocale();
  useEffect(() => citationPillStore.addHost(), []);
  const current = useSyncExternalStore(
    citationPillStore.subscribe,
    citationPillStore.get,
    () => null,
  );
  if (!current) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a one-button group, not a fieldset of inputs.
    <div
      {...textProps}
      className="citation-offer"
      role="group"
      aria-label={message('citation.selectedText')}
    >
      <Button
        variant="secondary"
        disabled={current.disabled}
        pending={current.pending}
        pendingLabel={message('citation.pending')}
        onPointerDown={(event) => {
          event.preventDefault();
          current.press();
        }}
        onPointerCancel={current.release}
        onClick={current.activate}
      >
        {message('citation.citeSelection')}
      </Button>
    </div>
  );
}
