import {
  type KeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useOptionalKeyboardShortcuts } from '../../contexts/KeyboardShortcutsContext';
import { useAnchoredPopover } from '../../hooks/useAnchoredPopover';
import { useCoarsePointer } from '../../hooks/useCoarsePointer';
import { useLocale } from '../../i18n/LocaleContext';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { Button } from '../Button';
import {
  CommandPaletteOverlay,
  CommandPalettePanel,
} from '../CommandPaletteSurface';
import { NewChatGlyph, SearchGlyph } from '../icons/Glyph';
import { Keycap } from '../Keycap';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import {
  ChatWorkspaceScope,
  type ChatWorkspaceScopeProps,
} from './ChatWorkspaceScope';
import { type WorkspaceChatGroup, WorkspaceChatRow } from './WorkspaceChatRows';

type PaletteAction = {
  id: string;
  label: string;
  glyph: typeof SearchGlyph;
  run: () => void;
};

export function ChatPalette({
  id,
  anchor,
  groups,
  scope,
  query,
  onQuery,
  activeChatSessionId,
  now,
  workFacts,
  onOpen,
  onClose,
  onNewChat,
  onSearchMessages,
  newChatLabel,
  pending,
  loadError,
  retry,
  openError,
  isMobile,
}: {
  id: string;
  anchor: () => HTMLElement | null;
  groups: WorkspaceChatGroup[];
  scope: ChatWorkspaceScopeProps;
  query: string;
  onQuery: (query: string) => void;
  activeChatSessionId: string | null | undefined;
  now: number;
  workFacts: React.ComponentProps<typeof WorkspaceChatRow>['workFacts'];
  onOpen: (item: HomeWorkItem, dock: boolean) => void;
  onClose: () => void;
  onNewChat: () => void;
  onSearchMessages: () => void;
  newChatLabel: string;
  pending: boolean;
  loadError: boolean;
  retry?: () => void;
  openError?: string;
  isMobile?: boolean;
}) {
  const locale = useLocale();
  const bounds = useAnchoredPopover({ anchor, width: 620, height: 450 });
  const coarsePointer = useCoarsePointer();
  const isMac = useOptionalKeyboardShortcuts()?.isMac;
  const listId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const [selectedId, setSelectedId] = useState<string>();
  const actions: PaletteAction[] = [
    {
      id: 'new-chat',
      label: newChatLabel,
      glyph: NewChatGlyph,
      run: onNewChat,
    },
    {
      id: 'search-messages',
      label: 'Search messages',
      glyph: SearchGlyph,
      run: onSearchMessages,
    },
  ];
  const rows = groups.flatMap((group) => group.rows);
  const options = [
    ...rows.map(({ item }) => ({
      id: item.id,
      run: (dock: boolean) => onOpen(item, dock),
    })),
    ...actions,
  ];
  const selectedIndex = options.findIndex(({ id }) => id === selectedId);
  const index = selectedIndex < 0 && rows.length > 0 ? 0 : selectedIndex;
  const optionId = (i: number) => `${listId}-${i}`;
  const activeOptionId = index < 0 ? undefined : optionId(index);

  useLayoutEffect(() => {
    if (!activeOptionId) return;
    document
      .getElementById(activeOptionId)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeOptionId]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposingKeyEvent(event)) return true;
    if (!(event.target instanceof HTMLInputElement)) return;
    const count = options.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next =
        index < 0
          ? event.key === 'ArrowDown'
            ? 0
            : count - 1
          : (index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
      setSelectedId(options[next].id);
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      options[index]?.run(event.ctrlKey || event.metaKey);
    }
  };

  let offset = 0;
  return (
    <CommandPaletteOverlay onClose={onClose}>
      <CommandPalettePanel
        id={id}
        label={locale.ui('Open chat')}
        onKeyDown={onKeyDown}
        bounds={bounds}
        coarsePointer={coarsePointer}
        searchRef={searchRef}
        restoreFocusOnClose={false}
      >
        <div className="command-palette__input-row">
          <div className="command-palette__search-field">
            <SearchGlyph className="command-palette__search-icon" />
            <input
              ref={searchRef}
              className="command-palette__input"
              type="text"
              role="combobox"
              aria-label={locale.ui('Search chats')}
              placeholder={locale.ui('Search chats')}
              aria-autocomplete="list"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={activeOptionId}
              value={query}
              onChange={(event) => {
                setSelectedId(undefined);
                onQuery(event.target.value);
              }}
            />
          </div>
          <ChatWorkspaceScope
            {...scope}
            onChange={(value) => {
              setSelectedId(undefined);
              scope.onChange(value);
            }}
          />
        </div>
        {openError && <ErrorState variant="compact" title={openError} />}
        <div className="command-palette__results">
          {pending && (
            <SkeletonBlock count={2} label={locale.ui('Loading chats')} />
          )}
          {loadError && (
            <ErrorState
              variant="compact"
              title={locale.ui("Couldn't load your chats")}
              action={
                retry && (
                  <Button {...locale.textProps} size="sm" onClick={retry}>
                    {locale.ui('Try again')}
                  </Button>
                )
              }
            />
          )}
          {!pending && !loadError && rows.length === 0 && (
            <div role="status">
              <Empty
                variant="compact"
                label={
                  query.trim()
                    ? 'Nothing matches this search'
                    : 'Nothing in this scope'
                }
              />
            </div>
          )}
          <div
            {...locale.textProps}
            id={listId}
            role="listbox"
            aria-label={locale.ui('Chats and actions')}
          >
            {groups.map((group) => (
              <fieldset key={group.key} className="chat-palette__fieldset">
                <legend className="chat-palette__group">{group.label}</legend>
                {group.rows.map(({ item, snoozed, sideChatParent }) => {
                  const rowIndex = offset++;
                  return (
                    <WorkspaceChatRow
                      key={item.id}
                      item={item}
                      snoozed={snoozed}
                      sideChatParent={sideChatParent}
                      now={now}
                      workFacts={workFacts}
                      activeChatSessionId={activeChatSessionId}
                      onActivate={(item) => onOpen(item, false)}
                      option={{
                        id: optionId(rowIndex),
                        selected: index === rowIndex,
                        match: query.trim(),
                        onHover: () => setSelectedId(item.id),
                      }}
                    />
                  );
                })}
              </fieldset>
            ))}
            <fieldset className="chat-palette-actions">
              <legend {...locale.textProps} className="chat-palette__group">
                {locale.ui('Actions')}
              </legend>
              {actions.map(({ id, label, glyph: Glyph, run }, i) => {
                const actionIndex = rows.length + i;
                return (
                  <Button
                    key={id}
                    variant="ghost"
                    role="option"
                    tabIndex={-1}
                    id={optionId(actionIndex)}
                    className="chat-palette__action"
                    aria-selected={index === actionIndex}
                    onPointerMove={() => setSelectedId(id)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={run}
                  >
                    <Glyph />
                    {label}
                  </Button>
                );
              })}
            </fieldset>
          </div>
        </div>
        {!isMobile && !coarsePointer && (
          <ul
            className="command-palette__legend chat-palette__legend"
            aria-label={locale.ui('Palette keys')}
          >
            <li>
              <Keycap>↑</Keycap> <Keycap>↓</Keycap> Move
            </li>
            <li>
              <Keycap>Enter</Keycap> Open
            </li>
            <li>
              <Keycap>{isMac ? '⌘Enter' : 'Ctrl+Enter'}</Keycap> Open in dock
            </li>
            <li>
              <Keycap>Esc</Keycap> Close
            </li>
          </ul>
        )}
      </CommandPalettePanel>
    </CommandPaletteOverlay>
  );
}
