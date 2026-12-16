export function monitoringConversationCaption(id: string): string {
  const collision = /:(\d{13}):(\d+)$/.exec(id);
  if (collision) return `${collision[1].slice(0, 8)}:${collision[2]}`;
  return id.slice(id.lastIndexOf(':') + 1, id.lastIndexOf(':') + 9);
}
