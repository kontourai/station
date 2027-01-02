import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { useKeptText } from '../../hooks/useKeptText';
import type { useStartSelection } from '../../hooks/useStartSelection';
import { dropText, type TextPlace } from '../../lib/kept-text';
import type { NewChatStartSelection } from '../../lib/newChatIntent';
import { textOwner } from '../../lib/text-owner';
import type { ApprovalMode } from '../../utils/approvalMode';
import type { KeptStart } from '../chat-start/useKeptStart';

/**
 * Keeps what is written in New chat over a reload, like Home does, for the
 * Project the draft was opened for. Loaded once the first view is there.
 */
export default function NewChatKeptText({
  openedFor,
  address,
  text,
  files,
  context,
  loading,
  approvalPick,
  agents,
  start,
  started,
  setText,
  setContext,
  setApprovalPick,
  room,
  say,
}: {
  /** The dock's Project, or '' for none. */
  openedFor: string;
  address: string;
  text: string;
  files: readonly File[];
  context: string;
  loading: boolean;
  approvalPick?: ApprovalMode;
  agents: readonly AgentData[];
  start: Pick<
    ReturnType<typeof useStartSelection>,
    'startSelection' | 'chooseAgent' | 'seedModelChoice'
  >;
  /** Its chat has started: the text lives there now. */
  started: RefObject<boolean>;
  setText: (text: string) => void;
  setContext: (context: string) => void;
  setApprovalPick: (mode: ApprovalMode | undefined) => void;
  room: (hasRoom: boolean) => void;
  /** What did not come back with it. */
  say: (kept: KeptStart) => void;
}) {
  const { namespace, observation } = useAuthorityPersistence();
  const person = textOwner(observation) ?? null;
  const managed = useManagedApprovalCeiling();
  const place = `new-chat:${openedFor}` as const;
  const lostFiles = useRef<readonly string[]>([]);
  const [choose, setChoose] = useState<NewChatStartSelection>();
  const chosen = (): NewChatStartSelection => ({
    ...(choose ?? start.startSelection()),
    ...(approvalPick ? { approvalMode: approvalPick } : {}),
  });
  const kept = useKeptText({
    place,
    // On the first visit to a Project, the dock's box is still for none.
    alsoFrom: openedFor ? 'new-chat:' : undefined,
    person,
    station: { address, namespace },
    text,
    now: JSON.stringify([files.length, loading, loading ? null : chosen()]),
    record: () => ({
      text,
      files: [...files.map(({ name }) => name), ...lostFiles.current],
      selection: loading ? choose : chosen(),
    }),
    isEmpty: () => !text.trim(),
    onFound: (found) => {
      const { selection } = found;
      const asked = selection?.approvalMode;
      const allowed = !asked || managed.clamp(asked) === asked;
      lostFiles.current = found.files;
      setText(found.text);
      if (selection) setContext(selection.context);
      setChoose(selection);
      setApprovalPick(allowed ? asked : undefined);
      say({
        lostFiles: found.files,
        loweredFrom: allowed ? undefined : asked,
      });
    },
    onRoom: room,
    onOtherPerson: () => {
      lostFiles.current = [];
      setText('');
      say({});
    },
  });
  // Another Project was chosen for the same text: it is not kept twice.
  const lastPlace = useRef<TextPlace>(place);
  useEffect(() => {
    if (lastPlace.current !== place) dropText(person, lastPlace.current);
    lastPlace.current = place;
  }, [person, place]);
  const find = useEffectEvent(() => kept.find());
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked for again once the Station says who it is.
  useEffect(() => find(), [address, namespace, place]);

  // The Agent and Model it was written for, once they are read.
  const chooseAgain = useEffectEvent(() => {
    if (!choose) return;
    setChoose(undefined);
    if (!choose.agentSlug) return;
    // Also when it is gone: the message goes to no other by itself.
    start.chooseAgent(choose.agentSlug);
    const target = agents.find(({ slug }) => slug === choose.agentSlug);
    if (target && choose.model) start.seedModelChoice(target, choose.model);
  });
  const canChoose = !loading && choose?.context === context;
  useEffect(() => {
    if (canChoose) chooseAgain();
  }, [canChoose]);

  const close = useEffectEvent(() => {
    if (started.current) kept.drop();
    else kept.leave();
  });
  useEffect(() => () => close(), []);
  return null;
}
