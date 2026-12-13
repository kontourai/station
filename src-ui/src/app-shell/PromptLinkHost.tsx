import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useNavigationActions } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { useProjects } from '../contexts/ProjectsContext';
import { toastStore } from '../contexts/ToastContext';
import { type NewChatIntent, openNewChatDraft } from '../lib/newChatIntent';
import {
  PROMPT_LINKS_PREVIEW,
  type PromptLinkRead,
  readPromptLink,
  withoutPromptLink,
} from '../lib/promptLink';
import { showChatPageOrDock } from './chat-placement';

/**
 * A link is usually the first thing a page loads, so the dock may still be
 * starting when the link is read: wait about ten seconds of frames for it.
 */
const COLD_LOAD_FRAMES = 600;

/** A docked draft shows about this many lines before the rest scrolls. */
const VISIBLE_DRAFT_LINES = 2;

/**
 * How long a link that names a Project waits for a Project list that is
 * neither loading nor loaded (not asked for yet, or failed) before it opens
 * without the Project.
 */
export const PROJECT_LIST_WAIT_MS = 5000;

/** A link read from the address and not yet dealt with. */
interface HeldLink {
  read: PromptLinkRead;
  since: number;
}

/**
 * Reads prompt links (`lib/promptLink.ts`) out of the address.
 *
 * A link is read once and leaves the address at once: the address is rewritten
 * in place before anything else happens, so the link is never copied onto a
 * later address, and a reload or Back does not open it again. What it carried
 * is held here and handed to {@link PromptLinkDelivery}, one link at a time, in
 * the order they arrived.
 *
 * With no link held this renders nothing and asks Station for nothing.
 */
export function PromptLinkHost() {
  const location = useSyncExternalStore(
    navigationStore.subscribe,
    navigationStore.getSnapshot,
  );
  // A link pasted into an open tab changes only the fragment.
  const [fragmentChanges, setFragmentChanges] = useState(0);
  useEffect(() => {
    const changed = () => setFragmentChanges((count) => count + 1);
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  const [held, setHeld] = useState<readonly HeldLink[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: both values are reasons to look at the address again.
  useEffect(() => {
    const fragment = window.location.hash;
    const read = readPromptLink(fragment);
    if (!read) return;
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${window.location.search}${withoutPromptLink(fragment)}`,
    );
    setHeld((links) => [...links, { read, since: Date.now() }]);
  }, [location, fragmentChanges]);

  const next = held[0];
  if (!next) return null;
  return (
    <PromptLinkDelivery
      link={next}
      onSettled={() =>
        setHeld((links) => links.filter((link) => link !== next))
      }
    />
  );
}

/**
 * Opens the draft one held link carries, once the previews have been read, the
 * Project list can say whether it has the link's Project, and a dock has taken
 * the draft. Then it calls `onSettled`, whatever became of the link.
 *
 * The draft goes to the dock as a request that fills only an empty draft and
 * never starts (`startWithDefault` is never set here), so whatever the link
 * says, the person presses Start.
 */
function PromptLinkDelivery({
  link,
  onSettled,
}: {
  link: HeldLink;
  onSettled: () => void;
}) {
  const previews = useFeaturePreviewsQuery();
  const {
    projects,
    isLoading: projectsLoading,
    isConfirmedLoaded: projectsConfirmed,
  } = useProjects();
  const { setDockState } = useNavigationActions();
  /** The link this has finished deciding about (delivered, or dropped). */
  const decided = useRef<HeldLink | null>(null);
  const [listWaits, setListWaits] = useState(0);
  const listWait = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(listWait.current), []);

  const deliver = useEffectEvent(() => {
    // A failed read of the previews decides nothing: the link waits for it.
    if (decided.current === link || !previews.isSuccess) return;
    const settle = (notice?: string) => {
      decided.current = link;
      if (notice) toastStore.show(notice);
      onSettled();
    };
    const enabled = Boolean(
      previews.data?.some(
        (preview) => preview.id === PROMPT_LINKS_PREVIEW && preview.enabled,
      ),
    );
    if (!enabled || link.read.kind === 'empty') return settle();
    if (link.read.kind === 'too-long')
      return settle("This link's text is too long to open as a draft.");
    const { draft } = link.read;
    if (draft.projectSlug && !projectsConfirmed) {
      const waited = Date.now() - link.since;
      if (projectsLoading || waited < PROJECT_LIST_WAIT_MS) {
        window.clearTimeout(listWait.current);
        if (!projectsLoading)
          listWait.current = window.setTimeout(
            () => setListWaits((count) => count + 1),
            PROJECT_LIST_WAIT_MS - waited,
          );
        return;
      }
    }
    decided.current = link;

    // A list that never loaded cannot vouch for a Project.
    const project = projectsConfirmed
      ? projects.find((entry) => entry.slug === draft.projectSlug)
      : undefined;
    let kept = false;
    const intent: NewChatIntent = {
      initialPrompt: draft.prompt,
      fillOnlyIfEmpty: true,
      onDraftKept: () => {
        kept = true;
      },
      ...(project ? { selection: { context: project.slug } } : {}),
    };
    void openNewChatDraft(
      intent,
      () => showChatPageOrDock(() => setDockState(true)),
      COLD_LOAD_FRAMES,
    ).then((taken) => {
      if (!taken) toastStore.show("Couldn't open Chat. Open the link again.");
      else if (kept)
        toastStore.show(
          'Kept your open draft. Clear it, then open the link again.',
        );
      else {
        // One notice about the text: what was taken out of it, and how much of
        // it there is when the draft box (which shows its first lines only)
        // cannot show it all.
        const lines = draft.prompt.split('\n').length;
        const long = lines > VISIBLE_DRAFT_LINES;
        if (draft.cleaned && long)
          toastStore.show(
            `Hidden text was removed from this link's draft. Read all ${lines} lines first.`,
          );
        else if (draft.cleaned)
          toastStore.show(
            "Hidden characters or long gaps were removed from this link's text.",
          );
        else if (long)
          toastStore.show(
            `This link's draft has ${lines} lines. Read all of it before you start.`,
          );
        if (draft.projectUnreadable || (draft.projectSlug && !project))
          toastStore.show(
            "Couldn't use the link's Project. Choose one in the draft.",
          );
      }
      onSettled();
    });
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: each value is a reason to decide again; `deliver` reads them.
  useEffect(() => {
    deliver();
  }, [link, listWaits, previews.isSuccess, projectsLoading, projectsConfirmed]);

  return null;
}
