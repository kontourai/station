import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { useNavigation } from '../../contexts/NavigationContext';
import { toastStore } from '../../contexts/ToastContext';
import type { useNewChatSelectionModel } from '../../hooks/useNewChatSelectionModel';
import { recheckStation, useStationReachable } from '../../hooks/useOwnFailure';
import type { useStartSelection } from '../../hooks/useStartSelection';
import {
  dropStartText,
  keepStartText,
  startTextTaken,
  takeStartText,
} from '../../lib/kept-start-text';
import type { NewChatStartSelection } from '../../lib/newChatIntent';
import {
  claimWaitingStart,
  endWaitingStart,
  leaveWaitingStart,
  type PressedAgent,
  removeWaitingStart,
  sameStation,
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
  readText: () => string;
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
  const { navigate } = useNavigation();
  const reachable = useStationReachable();
  const [pressedAgent, setPressedAgent] = useState<PressedAgent>();
  const pressedOn = useRef(station);
  const dockShowed = useRef(dockShows);
  const textKey = useRef<string>(undefined);
  const lostFiles = useRef<readonly string[]>([]);
  const takenUp = useRef(false);
  const managed = useManagedApprovalCeiling();
  const mounted = useRef(true);

  const takeUp = (from: WaitingStart, loweredFrom?: ApprovalMode) => {
    takenUp.current = from.since !== undefined;
    pressedOn.current = from.station;
    textKey.current = from.textKey;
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
  const comeBack = useEffectEvent(() => {
    if (waiting || box.readText().trim()) return;
    const kept = takeWaitingStart(station, projectSlug);
    if (kept) {
      takeUp(kept);
      return;
    }
    let here = true;
    // Taken by the window that is reloaded, or by the next one.
    void takeStartText(
      namespace,
      projectSlug,
      () => here && !box.readText().trim(),
    ).then((kept) => {
      if (!kept) return;
      const { selection } = kept;
      if (selection && !projectSlug) box.choose(selection.context);
      setChoose(selection);
      const asked = selection?.approvalMode;
      const allowed = !asked || managed.clamp(asked) === asked;
      const taken: WaitingStart = {
        ...kept,
        approvalPick: allowed ? asked : undefined,
        workspaceMode: selection?.workspaceMode,
        station,
        projectSlug,
        files: [],
        ended: 'closed',
      };
      takeUp(taken, allowed ? undefined : asked);
    });
    return () => {
      here = false;
    };
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked for again once the Station says who it is, or one ends.
  useEffect(() => comeBack(), [left, address, namespace, projectSlug]);

  // The Agent and Model it was for, once this window knows them.
  const [choose, setChoose] = useState<NewChatStartSelection>();
  const context = box.startSelection().context;
  const chooseAgain = useEffectEvent(() => {
    if (!choose) return;
    setChoose(undefined);
    const target = box.selection.viewModel.flatList.find(
      ({ slug }) => slug === choose.agentSlug,
    );
    if (!target) return;
    box.start.chooseAgent(target.slug);
    if (choose.model) box.start.seedModelChoice(target, choose.model);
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
    pressedOn.current = station;
    setPressedAgent(
      box.settled ??
        (loading || !agent
          ? undefined
          : { slug: agent.slug, name: agent.name }),
    );
  });
  const watchStation = useEffectEvent(() => {
    // Another Station is not the one Start was pressed for.
    if (sameStation(pressedOn.current, station)) pressedOn.current = station;
    else if (waiting) endWaitingStart(waiting, 'closed');
    else box.give({});
  });
  const { since, ended } = now;
  useEffect(() => {
    if (since !== undefined) pressed();
  }, [since]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: compared whenever the Station's address or authority changes.
  useEffect(() => {
    if (since !== undefined) watchStation();
  }, [since, address, namespace]);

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

  const leaving = useRef(false);
  const leave = useEffectEvent(() => {
    if (waiting || since === undefined) return;
    leaving.current = true;
    leaveWaitingStart({
      ...box.picks,
      station: pressedOn.current,
      projectSlug,
      text: box.readText(),
      files: box.files,
      agent: pressedAgent,
      textKey: textKey.current,
      // What it was bound to may be another's by the time it could start.
      ...(now.bound ? { ended: 'closed' } : { since }),
    });
  });
  // The page goes away while its Start waits: `WaitingStarts` goes on.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      leave();
    };
  }, []);
  // A window that closes ends the wait, not the message, and neither does a
  // second reload. Text and files are the ones Start was pressed with.
  const holding = since !== undefined || Boolean(ended);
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
  const keepText = useEffectEvent(() => {
    if (!sameStation(pressedOn.current, station)) return;
    textKey.current ??= keepStartText(namespace, projectSlug, {
      text: box.readText(),
      files: [...box.files.map(({ name }) => name), ...lostFiles.current],
      selection: chosen(),
    });
  });
  const dropText = useEffectEvent(() => {
    if (waiting || leaving.current) return;
    dropStartText(textKey.current);
    textKey.current = undefined;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: kept again under another authority, and once the choices are known.
  useEffect(() => {
    if (!holding) return;
    keepText();
    return () => dropText();
  }, [holding, loading, address, namespace, projectSlug]);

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
    if (startTextTaken(textKey.current)) {
      box.give({ ended: 'closed' });
      return 'cannot';
    }
    if (inTheWay) return 'cannot';
    if (!waiting && !elsewhere()) return undefined;
    if (waiting) claimWaitingStart(waiting);
    const text = box.readText();
    const { sent, busy, give } = box;
    const asPressed: WaitingStart = {
      ...box.picks,
      station: pressedOn.current,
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
        dropStartText(textKey.current);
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
