export const usageSlashCommand = {
  cmd: '/usage',
  description: 'Open this chat’s Usage tab',
};

export function isUsageCommand(command: string): boolean {
  return /^\/(usage|stats)$/i.test(command.trim());
}

export function usagePathForChat(conversationId?: string): string {
  return conversationId
    ? `/usage/${encodeURIComponent(conversationId)}`
    : '/usage';
}

export function usageCommandPath(
  command: string,
  conversationId?: string,
): string | undefined {
  if (isUsageCommand(command)) {
    return usagePathForChat(conversationId);
  }
}
