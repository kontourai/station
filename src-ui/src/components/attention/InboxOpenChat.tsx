import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';

export function InboxOpenChat({
  href,
  label = 'Open chat',
  onOpen,
}: {
  href?: string;
  label?: string;
  onOpen?: () => void;
}) {
  if (!href) return null;
  return (
    <a
      className="exact-request__link"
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
