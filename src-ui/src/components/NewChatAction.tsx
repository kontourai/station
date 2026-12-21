import { Tooltip } from '@kontourai/ui/react';
import type { ComponentProps } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import { Button } from './Button';
import { NewChatGlyph } from './icons/Glyph';
import './NewChatAction.css';

type NewChatActionProps = Omit<
  ComponentProps<typeof Button>,
  'children' | 'title'
> & {
  children?: string;
  title?: string;
  iconOnly?: boolean;
};

/** Shared creation action for dock, inbox, mobile and Coding chrome. */
export function NewChatAction({
  className = '',
  children,
  iconOnly = false,
  title,
  ...props
}: NewChatActionProps) {
  const locale = useLocale();
  if (iconOnly) {
    return (
      <Tooltip label={title ?? locale.ui('New chat')} placement="bottom">
        <Button
          {...locale.textProps}
          variant="ghost"
          className={`new-chat-action new-chat-action--icon ${className}`}
          aria-label={locale.ui('New chat')}
          {...props}
        >
          <NewChatGlyph />
        </Button>
      </Tooltip>
    );
  }
  return (
    <Button
      {...locale.textProps}
      variant="primary"
      className={`new-chat-action ${className}`}
      aria-label={locale.ui('New chat')}
      title={title}
      {...props}
    >
      <NewChatGlyph />
      <span>{children ?? locale.ui('New chat')}</span>
    </Button>
  );
}
