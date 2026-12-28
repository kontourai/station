import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';

export function InboxOpenChat({
  href,
  label = 'Open chat',
  asButton = false,
  onOpen,
}: {
  href?: string;
  label?: string;
  /** The entry's one step, drawn as every other entry draws it. */
  asButton?: boolean;
  onOpen?: () => void;
}) {
  if (!href) return null;
  return (
    <a
      className={asButton ? 'attention-open-link' : 'exact-request__link'}
      href={href}
      onClick={(event) => {
        if (!isPlainLeftClick(event)) return;
        event.preventDefault();
        navigateToAttentionTarget(href);
        onOpen?.();
      }}
    >
      {label}
    </a>
  );
}
