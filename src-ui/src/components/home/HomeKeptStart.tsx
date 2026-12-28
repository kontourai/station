import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useAuthorityPersistence } from '../../contexts/AuthorityPersistenceContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { toastStore } from '../../contexts/ToastContext';
import { useKeptText } from '../../hooks/useKeptText';
import type { useNewChatSelectionModel } from '../../hooks/useNewChatSelectionModel';
import { recheckStation, useStationReachable } from '../../hooks/useOwnFailure';
import type { useStartSelection } from '../../hooks/useStartSelection';
import { dropText, textTaken } from '../../lib/kept-text';
import type { NewChatStartSelection } from '../../lib/newChatIntent';
import { textOwner } from '../../lib/text-owner';
import {
  claimWaitingStart,
  endWaitingStart,
  leaveWaitingStart,
  type PressedAgent,
  removeWaitingStart,
  takeWaitingStart,
  useLeftWaitingStarts,
  type WaitingStart,
} from '../../lib/waiting-start';
import type { ApprovalMode } from '../../utils/approvalMode';
import { agentRunnability } from '../agent-runnability';
import {
  type SettledAgent,
  startAgentProblem,
} from '../chat-start/start-agent-problem';
import type { KeptStart } from '../chat-start/useKeptStart';

/** Decides a start that waited; `undefined` leaves it to the box. */
export type KeptStartHandler = (
  target: AgentData | undefined,
) => 'taken' | 'cannot' | undefined;

export interface KeptStartBox {
  /** The page is gone; this carries out the Start that was pressed on it. */
  waiting?: WaitingStart;
  projectSlug?: string;
  station: WaitingStart['station'];
  /** How the press stands now. */
  now: KeptStart;
  /** The field's text, for whoever has to follow each edit. */
  draft: {
    read: () => string;
    subscribe: (listener: () => void) => () => void;
  };
  files: File[];
  picks: Pick<WaitingStart, 'approvalPick' | 'autopilot' | 'workspaceMode'>;
  /** The Agent the box names, once it knows. */
  agent?: AgentData;
  /** Whom the message goes to, known while the list is still being read. */
  settled?: SettledAgent;
  /** The box's sentence when that Agent can't start. */
  problem?: string;
  loading: boolean;
  /** The chat or draft the dock shows over the box, or ''. */
  dockShows: string;
  /** Start was carried out: the dock is opening the chat. */
  handedOver: boolean;
  selection: ReturnType<typeof useNewChatSelectionModel>;
  startSelection: (target?: AgentData) => NewChatStartSelection;
  /** The person's own Project pick, known before the Projects are read. */
  pickedContext?: string;
  choose: (context: string) => void;
  start: Pick<
    ReturnType<typeof useStartSelection>,
    'chooseAgent' | 'seedModelChoice'
  >;
  /** Puts a message back into the box, as it was when Start was pressed. */
  fill: (from: WaitingStart) => void;
  give: (next: KeptStart) => void;
  sayWhy: (reason: string | undefined) => void;
  room: (hasRoom: boolean) => void;
  busy: (busy: boolean) => void;
  /** Its chat exists: the message leaves the box. */
  sent: (text: string) => void;
}

/**
 * What a Start that waits needs beyond its box: it goes on when the page is
 * left, belongs to one Station, Agent and window, and its message outlives a
 * closed window. Loaded once Home has painted.
 */
export default function HomeKeptStart({
  box,
  handler,
}: {
  box: KeptStartBox;
  handler: RefObject<KeptStartHandler | null>;
}) {
  const { waiting, projectSlug, station, now, agent, loading, dockShows } = box;
  const { address, namespace } = station;
  const person = textOwner(useAuthorityPersistence().observation) ?? null;
  const { navigate } = useNavigation();
  const reachable = useStationReachable();
  const [pressedAgent, setPressedAgent] = useState<PressedAgent>();
  const dockShowed = useRef(dockShows);
  const lostFiles = useRef<readonly string[]>([]);
  const takenUp = useRef(false);
  const managed = useManagedApprovalCeiling();
  const mounted = useRef(true);

  const { since, ended } = now;
  // The Agent and Model it was for, once this window knows them.
  const [choose, setChoose] = useState<NewChatStartSelection>();
  const chosen = (): NewChatStartSelection | undefined => {
    if (choose) return choose;
    // Autopilot is a permission for now, not for after a reload.
    const { autopilot: _autopilot, ...rest } = box.startSelection(agent);
    if (!loading) return rest;
    // Nothing is read yet: only what the person picked is certain.
    const { approvalMode, workspaceMode } = rest;
    return box.pickedContext
      ? { context: box.pickedContext, approvalMode, workspaceMode }
      : undefined;
  };
  const place = projectSlug ? (`project:${projectSlug}` as const) : 'home';
  const keptText = useKeptText({
    place,
    person,
    station,
    text: useSyncExternalStore(box.draft.subscribe, box.draft.read),
    now: JSON.stringify([
      since !== undefined || Boolean(ended),
      loading,
      box.files.length,
      loading ? null : chosen(),
    ]),
    record: () => ({
      text: box.draft.read(),
      pressed: since !== undefined || Boolean(ended),
      files: [...box.files.map(({ name }) => name), ...lostFiles.current],
      selection: chosen(),
    }),
    isEmpty: () => !box.draft.read().trim(),
    before: () => {
      const kept = takeWaitingStart(station, projectSlug);
      if (kept) takeUp(kept);
      return Boolean(kept);
    },
    onFound: ({ text, pressed, files, selection }) => {
      if (selection && !projectSlug) box.choose(selection.context);
      setChoose(selection);
      const asked = selection?.approvalMode;
      const allowed = !asked || managed.clamp(asked) === asked;
      const taken: WaitingStart = {
        text,
        files: [],
        lostFiles: files,
        approvalPick: allowed ? asked : undefined,
        workspaceMode: selection?.workspaceMode,
        station,
        projectSlug,
        ended: pressed ? 'closed' : undefined,
      };
      takeUp(taken, allowed ? undefined : asked);
    },
    onRoom: box.room,
    onOtherPerson: (before) => {
      const names = lostFiles.current;
      lostFiles.current = [];
      if (waiting) endWaitingStart(waiting, 'closed');
      else {
        // It waits for whoever wrote it, files and all.
        if (box.draft.read().trim())
          leaveWaitingStart({
            ...box.picks,
            station: before,
            projectSlug,
            text: box.draft.read(),
            files: box.files,
            lostFiles: [...names],
            agent: pressedAgent,
            ended: since !== undefined ? 'closed' : ended,
          });
        box.give({});
        box.fill({ station, text: '', files: [] });
      }
    },
  });
  const takeUp = (from: WaitingStart, loweredFrom?: ApprovalMode) => {
    takenUp.current = from.since !== undefined;
    // Taken up while nobody is confirmed, it is still its writer's.
    keptText.owner.current = from.station;
    lostFiles.current = from.lostFiles ?? [];
    setPressedAgent(from.agent);
    box.fill(from);
    box.give({
      since: from.since,
      ended: from.ended,
      lostFiles: from.lostFiles,
      loweredFrom,
    });
  };
  const goOn = useEffectEvent(() => {
    if (waiting) takeUp(waiting);
  });
  useEffect(() => goOn(), []);
  const left = useLeftWaitingStarts();
  const comeBack = useEffectEvent(() =>
    waiting ? undefined : keptText.find(),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked for again once the Station says who it is, or one ends.
  useEffect(() => comeBack(), [left, address, namespace, projectSlug]);

  const context = box.startSelection().context;
  const chooseAgain = useEffectEvent(() => {
    if (!choose) return;
    setChoose(undefined);
    if (!choose.agentSlug) return;
    // Also when it is gone: the message goes to no other by itself.
    box.start.chooseAgent(choose.agentSlug);
    const target = box.selection.viewModel.flatList.find(
      ({ slug }) => slug === choose.agentSlug,
    );
    if (target && choose.model) box.start.seedModelChoice(target, choose.model);
  });
  const canChoose = !loading && choose?.context === context;
  useEffect(() => {
    if (canChoose) chooseAgain();
  }, [canChoose]);

  const pressed = useEffectEvent(() => {
    dockShowed.current = dockShows;
    if (!reachable) recheckStation();
    if (takenUp.current) {
      takenUp.current = false;
      return;
    }
    setPressedAgent(
      box.settled ??
        (loading || !agent
          ? undefined
          : { slug: agent.slug, name: agent.name }),
    );
  });
  useEffect(() => {
    if (since !== undefined) pressed();
  }, [since]);
  const elsewhere = () => dockShows !== '' && dockShows !== dockShowed.current;
  const sayItEnded = useEffectEvent(() => {
    if (!ended || ended === 'closed') return;
    if (waiting) endWaitingStart(waiting, ended);
    else if (!elsewhere()) return;
    toastStore.upsert({
      dedupeKey: 'waiting-start',
      tone: 'warning',
      message: projectSlug
        ? 'Your message on the Project’s page hasn’t started. It is still there.'
        : 'Your message on Home hasn’t started. It is still there.',
      actions: [
        {
          label: 'Open',
          opensDestination: true,
          onClick: () =>
            navigate(
              projectSlug
                ? `/projects/${encodeURIComponent(projectSlug)}`
                : '/',
            ),
        },
      ],
    });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once each time it ends.
  useEffect(() => sayItEnded(), [ended]);

  const leave = useEffectEvent(() => {
    if (waiting || !box.draft.read().trim()) return;
    if (box.handedOver) {
      // The dock has it now, and gives it back if no chat comes of it.
      dropText(person, place);
      return;
    }
    // Without a sign-in nobody can say whose text it is on the next page.
    if (since === undefined && !namespace) return;
    keptText.write();
    leaveWaitingStart({
      ...box.picks,
      station: keptText.owner.current,
      projectSlug,
      text: box.draft.read(),
      files: box.files,
      lostFiles: [...lostFiles.current],
      agent: pressedAgent,
      // What it was bound to may be another's by the time it could start.
      since: now.bound ? undefined : since,
      ended: now.bound ? 'closed' : ended,
    });
  });
  // The page goes away: its text is there again with it, files and all. A
  // Start that waits goes on meanwhile (`WaitingStarts`).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      leave();
    };
  }, []);
  // Start was pressed for the Agent the box named then, for no other.
  const another =
    (box.settled ?? agent)?.slug !== pressedAgent?.slug ||
    (!box.settled && agent && !agentRunnability(agent).runnable);
  const inTheWay =
    pressedAgent && !loading
      ? (box.problem ??
        (another
          ? startAgentProblem({ ...pressedAgent, by: 'picked' })
          : undefined))
      : undefined;
  const sayWhy = useEffectEvent(() => box.sayWhy(inTheWay));
  // biome-ignore lint/correctness/useExhaustiveDependencies: handed up when it changes.
  useEffect(() => sayWhy(), [inTheWay]);

  useImperativeHandle(handler, () => (target) => {
    // Another window took this one, asleep, for closed: it has the message.
    if (textTaken(person, place)) {
      box.give({ ended: 'closed' });
      return 'cannot';
    }
    if (inTheWay) return 'cannot';
    if (!waiting && !elsewhere()) return undefined;
    if (waiting) claimWaitingStart(waiting);
    const text = box.draft.read();
    const { sent, busy, give } = box;
    const asPressed: WaitingStart = {
      ...box.picks,
      station: keptText.owner.current,
      projectSlug,
      text,
      files: box.files,
      agent: pressedAgent,
      ended: 'cannot',
    };
    let settled = false;
    const settle = (started: boolean) => {
      if (settled) return;
      settled = true;
      if (!started && !waiting && !mounted.current) {
        // The page went away meanwhile: it finds its message when it is back.
        leaveWaitingStart(asPressed);
        return;
      }
      busy(false);
      if (!started) give({ ended: 'cannot' });
      else if (waiting) {
        dropText(person, place);
        removeWaitingStart(waiting);
      } else sent(text);
    };
    busy(true);
    void import('./unseenStart')
      .then(({ startUnseen }) =>
        startUnseen(
          target,
          box.startSelection(target),
          box.selection,
          text,
          box.files,
          () => mounted.current,
          settle,
        ),
      )
      .catch(() => settle(false));
    return 'taken';
  });
  return null;
}
