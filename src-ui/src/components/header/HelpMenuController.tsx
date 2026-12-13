import type { ComponentProps } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useLaunchChat } from '../../hooks/useActiveChatSessions';
import { HelpMenu } from './HelpMenu';

type HelpMenuControllerProps = Omit<
  ComponentProps<typeof HelpMenu>,
  'onSelectPrompt'
> & {
  onSelectPrompt: (
    prompt: string,
    launchChat: ReturnType<typeof useLaunchChat>,
  ) => void;
};

export function HelpMenuController({
  onSelectPrompt,
  ...props
}: HelpMenuControllerProps) {
  const { apiBase } = useApiBase();
  const launchChat = useLaunchChat(apiBase);
  return (
    <HelpMenu
      {...props}
      onSelectPrompt={(prompt) => onSelectPrompt(prompt, launchChat)}
    />
  );
}
