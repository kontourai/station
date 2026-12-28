/** What the chat says while messages wait, or when one wasn't sent. */
export interface ModelHold {
  /** Messages Station turned down. The person decides what happens to them. */
  notSent?: number;
  /** The person's own messages waiting, the held one included. */
  waiting: number;
  /** The name of the model that is gone. */
  model?: string;
  /** The connection nobody answers at. The messages go once it does. */
  connection?: string;
  /** Only the person who queued the message can choose. */
  canChoose: boolean;
}

export const goneModelText = (model: string) =>
  `${model} is no longer offered.`;

export const silentConnectionText = (connection: string) =>
  `${connection} can’t be reached.`;

export const notSentText = (count: number) =>
  count === 1 ? '1 message wasn’t sent' : `${count} messages weren’t sent`;
