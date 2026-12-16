// Keep the send boundary independent of the launcher's lazy preview and suggestions.
interface CommandLauncherSendBoundary<TAttachment> {
  handleInputChange: (intent: string) => void;
  handleSend: (
    intent: string,
    attachments: TAttachment[],
  ) => void | Promise<void>;
}

export async function submitCommandLauncherIntent<TAttachment>(
  intent: string,
  attachments: TAttachment[],
  boundary: CommandLauncherSendBoundary<TAttachment>,
) {
  const normalized = intent.trim();
  if (!normalized) return;
  boundary.handleInputChange(normalized);
  await boundary.handleSend(normalized, attachments);
}
