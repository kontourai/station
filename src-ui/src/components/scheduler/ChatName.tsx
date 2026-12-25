import './ChatName.css';

/**
 * What a chat is called, in quotation marks: a chat is often named by its first
 * message, which would otherwise read as a question to the person. The name
 * gives way when there is little room, the closing mark stays.
 */
export function ChatName({ name }: { name: string }) {
  return (
    <span className="chat-name" title={name}>
      “<span className="chat-name__text">{name}</span>”
    </span>
  );
}
