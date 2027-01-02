import { useMemo } from 'react';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';

const KEY = 'station-task-proposals-not-now';
/** Enough for the chats a person still reads; the oldest answers go first. */
const LIMIT = 200;

const proposalKey = (sessionId: string, turnId: string) =>
  `${sessionId}\n${turnId}`;

function answers(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(saved)
      ? saved.filter((item) => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

/** Whether this device was told "Not now" for the Task offered in this turn. */
export function taskProposalDeclined(sessionId: string, turnId: string) {
  return answers().includes(proposalKey(sessionId, turnId));
}

export function setTaskProposalDeclined(
  sessionId: string,
  turnId: string,
  declined: boolean,
) {
  const key = proposalKey(sessionId, turnId);
  const rest = answers().filter((item) => item !== key);
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify((declined ? [...rest, key] : rest).slice(-LIMIT)),
    );
  } catch {
    // Without storage the answer holds until the chat is opened again.
  }
}

const ACCEPTED = 'station-task-proposals-accepted';

function acceptedAnswers() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(ACCEPTED) ?? '[]');
    if (Array.isArray(saved)) {
      return new Map(
        saved.filter(
          (item): item is [string, string] =>
            Array.isArray(item) &&
            item.length === 2 &&
            typeof item[0] === 'string' &&
            typeof item[1] === 'string',
        ),
      );
    }
  } catch {
    // Storage can be blocked on this device.
  }
  return new Map<string, string>();
}

/** A hint for the host card's shape only. Navigation always needs a live Task id. */
export function useTaskProposalAcceptance(sessionId: string, turnId: string) {
  const { namespace } = useAuthorityPersistence();
  const key = namespace && JSON.stringify([namespace, sessionId, turnId]);
  return useMemo(
    () => ({
      remembered: key ? acceptedAnswers().get(key) : undefined,
      remember(taskId: string | undefined) {
        if (!key) return;
        const answers = acceptedAnswers();
        if (answers.get(key) === taskId) return;
        answers.delete(key);
        if (taskId) answers.set(key, taskId);
        try {
          localStorage.setItem(
            ACCEPTED,
            JSON.stringify([...answers].slice(-LIMIT)),
          );
        } catch {
          // The confirmed answer still works in this chat.
        }
      },
    }),
    [key],
  );
}
