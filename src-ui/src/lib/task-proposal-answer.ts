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
