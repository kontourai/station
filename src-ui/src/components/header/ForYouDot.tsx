import { useForYouUnseen } from '../notifications/for-you-seen';
import { usePersonMentions } from '../notifications/person-mentions';
import './ForYouDot.css';

/**
 * Somebody mentioned this person, joined, or asked them something, and no list
 * has shown it yet. Quiet, and no number: that is for what needs them.
 */
export function ForYouDot({ id }: { id: string }) {
  const { mentions } = usePersonMentions();
  return useForYouUnseen(mentions) ? (
    <span className="for-you-dot">
      <span id={id} className="sr-only">
        New for you
      </span>
    </span>
  ) : null;
}
