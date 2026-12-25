import './ChatName.css';

/**
 * What a chat is called, in quotation marks: a chat is often named by its first
 * message, which would otherwise read as a question to the person. With little
 * room, the name ends in "…" and the closing mark goes with what is cut: after
 * the "…" it would stand apart, by the room of the letter that didn't fit.
 */
export function ChatName({ name }: { name: string }) {
  return (
    <span className="chat-name" title={name}>
      “{name}”
    </span>
  );
}
