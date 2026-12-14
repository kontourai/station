import type { ComponentPropsWithoutRef, MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useIsMobile } from '../hooks/useIsMobile';
import { Button } from './Button';
import { CreatePlusButton } from './CreatePlusButton';
import { PageFrameActions } from './page-frame';
import './PageCreateAction.css';

/** The primary action in the page header, including on narrow screens. */
export function PageHeaderAction(
  props: Omit<ComponentPropsWithoutRef<typeof Button>, 'variant'>,
) {
  return (
    <PageFrameActions>
      <Button variant="primary" {...props} />
    </PageFrameActions>
  );
}

/**
 * A page's one creation action. On desktop it is the labelled primary button
 * in the page header's action cell. On a phone the stacked header would give
 * it a row of its own, so it becomes a floating "+" in the bottom-right,
 * above the chat dock and safe area, keeping the label as its accessible
 * name. Use it only for creating something; other page actions stay in the
 * header.
 *
 * A page that has room for the action in its own flow passes
 * `phone="inline"`: on a phone it is then the same labelled button, on a line
 * of its own where it is mounted, and nothing floats over the page's content.
 */
export function PageCreateAction({
  label,
  onClick,
  disabled = false,
  disabledReason,
  phone = 'floating',
}: {
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  /** Shown as the control's title when `disabled`, so the refusal says why. */
  disabledReason?: string;
  phone?: 'floating' | 'inline';
}) {
  const isMobile = useIsMobile();
  const title = disabled && disabledReason ? disabledReason : undefined;
  if (!isMobile)
    return (
      <PageHeaderAction
        size="sm"
        disabled={disabled}
        title={title}
        onClick={onClick}
      >
        {label}
      </PageHeaderAction>
    );
  if (phone === 'inline')
    return (
      <div className="page-create-action--inline">
        <Button
          variant="primary"
          disabled={disabled}
          title={title}
          onClick={onClick}
        >
          {label}
        </Button>
      </div>
    );
  // Portaled: the page frame's entrance animation would otherwise become the
  // containing block for `position: fixed`.
  return createPortal(
    <div className="page-create-action">
      <CreatePlusButton
        label={label}
        title={title}
        disabled={disabled}
        onClick={onClick}
      />
    </div>,
    document.body,
  );
}
