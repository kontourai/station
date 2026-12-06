import {
  useEngineConnectionsQuery,
  useRecordNewChatDefaultMutation,
} from '@kontourai/station-sdk';
import { Field, Select } from '@kontourai/ui/react';
import { type RefObject, useEffect, useId, useRef } from 'react';
import { useAgents, useAgentsLoaded } from '../contexts/AgentsContext';
import { useConfig } from '../contexts/ConfigContext';
import { useCatalogModelLabel } from '../hooks/useCatalogModelLabel';
import { resolveAgentExecution } from '../utils/execution';
import { log } from '../utils/logger';
import {
  selectChatReadyAgents,
  selectGlobalContextAgents,
} from './agent-selection-policy';
import { Button } from './Button';
import {
  aliasFoldedAway,
  newChatDefaultRow,
} from './modals/new-chat-modal-utils';
import './NewChatDefaultChooser.css';

/**
 * What the default for new chats is and what it could be changed to. One
 * reading, shared by every surface that offers to change it (the Customize
 * line and Home's first-run links), so they cannot disagree about whether
 * there is a default or what the choices are.
 *
 * `canChange` is the one rule for showing a way to change it: Station has
 * recorded a default, the catalog has been read, and at least one Agent can
 * be chosen.
 */
export function useNewChatDefaultChoices() {
  const config = useConfig();
  const agents = useAgents();
  const agentsLoaded = useAgentsLoaded();
  const { data: agentConnections = [] } = useEngineConnectionsQuery();
  const stored = config?.newChatDefault;
  const global = selectGlobalContextAgents(agents);
  const folded = aliasFoldedAway(global);
  const choices = selectChatReadyAgents({
    agents: global,
    agentConnections,
  }).filter((agent) => !folded(agent));
  const rowSlug = stored ? newChatDefaultRow(global, stored.agent) : undefined;
  const current = global.find((agent) => agent.slug === rowSlug);
  return {
    stored,
    agentsLoaded,
    global,
    choices,
    current,
    canStart: choices.some((agent) => agent.slug === current?.slug),
    canChange: Boolean(stored) && agentsLoaded && choices.length > 0,
  };
}

/**
 * The default's Agent named as the composer chip names it: its name, then its
 * model when it records one (the engine's own default is not a model worth
 * naming). The composer chip's own fallback: the Agent's execution model, else
 * the model it records on itself.
 */
function useNewChatDefaultName(
  current: ReturnType<typeof useNewChatDefaultChoices>['current'],
): string | undefined {
  const { resolveModelLabel } = useCatalogModelLabel();
  const modelId = current ? resolveAgentExecution(current).model : undefined;
  const modelLabel = modelId ? resolveModelLabel(modelId) : null;
  return current && modelLabel && modelLabel !== 'Default'
    ? `${current.name} · ${modelLabel}`
    : current?.name;
}

/** One run of the sentence: plain words, or the Agent's name in bold. */
export interface DefaultSentenceSegment {
  text: string;
  strong?: boolean;
}

/**
 * The sentence that says what new chats start on, as segments, or `null` while
 * nothing is recorded or the catalog is unread. One builder for every surface
 * that says it (the Customize line and Home's links), so they read the same:
 * the Agent named as the composer chip names it, why it was chosen when Station
 * chose it, and that it cannot start when it cannot.
 */
export function useNewChatDefaultSentence(): DefaultSentenceSegment[] | null {
  const { stored, agentsLoaded, current, canStart } =
    useNewChatDefaultChoices();
  const named = useNewChatDefaultName(current);
  if (!stored || !agentsLoaded) return null;
  if (!current)
    return [{ text: 'The Agent new chats start on is no longer here.' }];
  return [
    { text: 'New chats start on ' },
    { text: named ?? '', strong: true },
    {
      text: !canStart
        ? ", which can't start right now."
        : stored.reason === 'first-signed-in'
          ? ' because it was signed in first.'
          : '.',
    },
  ];
}

/** The sentence's segments, the Agent's name in bold. */
export function NewChatDefaultWords({
  segments,
}: {
  segments: readonly DefaultSentenceSegment[];
}) {
  return segments.map((segment, index) =>
    segment.strong ? (
      <strong key={`${index}-${segment.text}`}>{segment.text}</strong>
    ) : (
      segment.text
    ),
  );
}

/**
 * "New chats start on": a Select over the Agents a chat can start on, and
 * Cancel. Picking one records it as chosen; on success it calls `onClose`, and
 * on failure it says so in place and stays open for another try. It takes
 * keyboard focus when it opens, so the person who opened it lands in it, and
 * gives focus back to `restoreFocusTo` (what opened it) when it closes, but
 * only if it still owned focus: a save that finishes after the person moved to
 * another control closes the chooser and leaves their focus where it is. A
 * close that arrives after the chooser was already dismissed does nothing.
 */
export function NewChatDefaultChooser({
  onClose,
  restoreFocusTo,
}: {
  onClose: () => void;
  restoreFocusTo: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const open = useRef(false);
  const ownsFocus = useRef(true);
  const { choices, current, canStart } = useNewChatDefaultChoices();
  useEffect(() => {
    open.current = true;
    ownsFocus.current = true;
    root.current?.querySelector('select')?.focus();
    // Focus that lands on a control outside the chooser is the person's move;
    // focus that merely leaves (a disabled Select) is not.
    const onFocusIn = (event: FocusEvent) => {
      ownsFocus.current = root.current?.contains(event.target as Node) ?? false;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => {
      open.current = false;
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);
  const close = () => {
    if (!open.current) return;
    const giveBack = ownsFocus.current;
    onClose();
    if (giveBack) restoreFocusTo.current?.focus();
  };
  const record = useRecordNewChatDefaultMutation({
    onSuccess: close,
    onError: (error) =>
      log.api('Failed to change the default for new chats:', error),
  });
  return (
    <div className="new-chat-default-chooser" ref={root}>
      <Field label="New chats start on" htmlFor={`${id}-agent`}>
        <Select
          id={`${id}-agent`}
          value={canStart ? current?.slug : ''}
          disabled={record.isPending}
          onChange={(event) => {
            const picked = choices.find(
              (agent) => agent.slug === event.target.value,
            );
            if (picked) record.mutate({ agent: picked.slug, reason: 'chosen' });
          }}
        >
          {canStart ? null : <option value="">Choose an Agent</option>}
          {choices.map((agent) => (
            <option key={agent.slug} value={agent.slug}>
              {agent.name}
            </option>
          ))}
        </Select>
      </Field>
      <Button variant="secondary" disabled={record.isPending} onClick={close}>
        Cancel
      </Button>
      {record.isError ? (
        <p className="new-chat-default-chooser__error">
          Couldn't change it. Try again.
        </p>
      ) : null}
    </div>
  );
}
