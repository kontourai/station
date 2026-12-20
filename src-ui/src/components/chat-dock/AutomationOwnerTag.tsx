import type { ConversationOwningAutomation } from '@kontourai/station-contracts/orchestration';
import { createContext, useContext } from 'react';
import { useNavigationOptional } from '../../contexts/NavigationContext';
import { CalendarGlyph } from '../icons/Glyph';
import { Tag } from '../Tag';
import './AutomationOwnerTag.css';

const NO_OWNERS: ReadonlyMap<string, ConversationOwningAutomation> = new Map();

/**
 * The Automation that owns each listed conversation, by conversation id, from
 * the conversation inventory (`ConversationListItem.automation`). Held beside
 * the work items rather than on `HomeWorkItem`, whose fields are the Home
 * role's consented projection (`home-role-projection.ts`).
 */
export const OwningAutomations =
  createContext<ReadonlyMap<string, ConversationOwningAutomation>>(NO_OWNERS);

/** The Automation that owns `conversationId`, when the inventory names one. */
export function useOwningAutomation(
  conversationId: string | undefined,
): ConversationOwningAutomation | undefined {
  const owners = useContext(OwningAutomations);
  return conversationId ? owners.get(conversationId) : undefined;
}

/**
 * Says a chat belongs to an Automation: the dedicated conversation its runs
 * land in (`ConversationListItem.automation`). The full name is its hover
 * text and is read out with it.
 *
 * `link` opens the automation's own page (`/automations/<name>`); a row's
 * meta line leaves it off, because the whole row is already a button.
 */
export function AutomationOwnerTag({
  automation,
  link = false,
}: {
  automation: ConversationOwningAutomation;
  link?: boolean;
}) {
  const navigation = useNavigationOptional();
  const tag = (
    <Tag className="automation-owner">
      <CalendarGlyph aria-hidden="true" />
      Automation
      <span className="sr-only">: {automation.label}</span>
    </Tag>
  );
  if (!link || !navigation)
    return (
      <span
        className="automation-owner__frame"
        data-testid="automation-owner"
        title={`Automation: ${automation.label}`}
      >
        {tag}
      </span>
    );
  return (
    <button
      type="button"
      className="automation-owner__frame automation-owner__link"
      data-testid="automation-owner"
      data-no-dock-drag=""
      title={`Open automation: ${automation.label}`}
      onClick={() =>
        navigation.navigate(
          `/automations/${encodeURIComponent(automation.name)}`,
        )
      }
    >
      {tag}
    </button>
  );
}
