import {
  isPlainLeftClick,
  navigateToAttentionTarget,
} from '../../utils/attentionOpen';

export function InboxOpenChat({
  href,
  onOpen,
}: {
  href?: string;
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
      Open chat
    </a>
  );
}
