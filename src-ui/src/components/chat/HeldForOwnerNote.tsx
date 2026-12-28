import type { ConversationInboxEntry } from '@kontourai/station-contracts/orchestration';
import { useAttentionQuery } from '@kontourai/station-sdk';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import {
  ANSWER_ON_OWNER_DEVICE,
  useOperatorNarrowedByDevice,
} from '../../hooks/useOperatorNarrowedByDevice';
import { useOwnerQuestionAction } from '../../hooks/useOwnerQuestionAction';
import { settingsStationAccess } from '../../hooks/useStationPolicyReadOnly';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../state/AttachedNotice';
import './HeldForOwnerNote.css';

/** Why Station holds a message: nobody has said yet whose it is. */
const WAITS_FOR_OWNER = new Set(['device_waiting', 'own_login_waiting']);

/**
 * The questions under Needs you that can settle such a message: whose a phone
 * or sign-in is, or keeping the access token it was queued with.
 */
const OWNER_QUESTIONS = new Set([
  'device-owner',
  'login-owner',
  'access-tokens-waiting',
]);

/**
 * One notice at the held messages that wait for the owner's answer about
 * whose phone, sign-in or token they belong to. It says only what holds in
 * every case: these wait, never that everything after them does, and it names
 * no device. Only who may answer gets a way to; the rest read that it waits.
 */
export function HeldForOwnerNote({
  entries,
}: {
  entries: readonly ConversationInboxEntry[];
}) {
  const waiting = entries.filter(
    (entry) =>
      entry.state === 'queued' &&
      entry.reasonCode !== undefined &&
      WAITS_FOR_OWNER.has(entry.reasonCode),
  );
  // Nothing waits for the owner: nothing to read, and nothing asked of the
  // page around it.
  if (waiting.length === 0) return null;
  return <HeldForOwnerNotice waiting={waiting} />;
}

function HeldForOwnerNotice({
  waiting,
}: {
  waiting: readonly ConversationInboxEntry[];
}) {
  const { observation } = useAuthorityPersistence();
  const narrowed = useOperatorNarrowedByDevice();
  const action = useOwnerQuestionAction();
  const { apiBase } = useApiBase();
  const attention = useAttentionQuery(apiBase);
  const one = waiting.length === 1;
  const subject = one ? 'A message waits' : `${waiting.length} messages wait`;
  const owner = settingsStationAccess(observation) === 'Owner';
  const notice: AttachedNoticeMessage = !owner
    ? { tone: 'info', text: `${subject} for the Station owner’s answer.` }
    : narrowed
      ? { tone: 'info', text: `${subject}. ${ANSWER_ON_OWNER_DEVICE}` }
      : waiting.some((entry) => entry.reasonCode === 'own_login_waiting')
        ? // Until Station knows its own Tailscale sign-in, an older phone may
          // read as the owner here while its answer would be refused: no way
          // to answer from here, only where it is sure to count.
          {
            tone: 'warning',
            text: `${subject} until Station knows whose ${one ? 'it is' : 'they are'}.`,
            detail:
              'Station may settle it once Tailscale runs on its computer. Otherwise, answer on Station’s computer.',
          }
        : attention.isSuccess &&
            !attention.data.items.some((item) => OWNER_QUESTIONS.has(item.kind))
          ? // Nothing under Needs you can settle it (a list of devices that
            // was lost): what remains is at the message itself.
            {
              tone: 'warning',
              text: `${subject}, but Station can’t tell any more whose ${one ? 'it is' : 'they are'}.`,
            }
          : {
              tone: 'warning',
              text: `${subject} for your answer under Needs you.`,
              ...(action ? { action } : {}),
            };
  // The notice look the page uses for what stays on screen: its colour, icon
  // and a real button, in the flow above the message box. A warning where the
  // owner can act on it; news for whoever can only wait.
  return (
    <div className="held-for-owner" data-testid="held-for-owner">
      <AttachedNotice notice={notice} />
    </div>
  );
}
