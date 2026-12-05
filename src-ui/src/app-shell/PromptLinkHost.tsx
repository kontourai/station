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

/**
 * Opens the draft a prompt link carries (`lib/promptLink.ts`).
 *
 * The draft goes to the dock as a request that fills only an empty draft and
 * never starts (`startWithDefault` is never set here), so whatever the link
 * says, the person presses Start.
 *
 * A link is read once and leaves the address at once: the address is rewritten
 * in place before anything else happens, so the link is never copied onto a
 * later address, and a reload or Back does not open it again. What it carried
 * is held here until it can be delivered: once the previews have been read,
 * the Project list can say whether it has the link's Project, and a dock has
 * taken the draft. A link that arrives while another is on its way waits its
 * turn.
 */
export function PromptLinkHost() {
  const location = useSyncExternalStore(
    navigationStore.subscribe,
    navigationStore.getSnapshot,
  );
  // A link pasted into an open tab changes only the fragment; and a link held
  // here is looked at again when what it waited for may have changed.
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    const lookAgain = () => setLooks((count) => count + 1);
    window.addEventListener('hashchange', lookAgain);
    return () => window.removeEventListener('hashchange', lookAgain);
  }, []);
  const previews = useFeaturePreviewsQuery();
  const {
    projects,
    isLoading: projectsLoading,
    isConfirmedLoaded: projectsConfirmed,
  } = useProjects();
  const { setDockState } = useNavigationActions();
  /** The newest link read from the address and not yet dealt with. */
  const held = useRef<{ read: PromptLinkRead; since: number } | null>(null);
  /** A draft is on its way to a dock. */
  const delivering = useRef(false);
  const listWait = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(listWait.current), []);

  const deliver = useEffectEvent(() => {
    const fragment = window.location.hash;
    const read = readPromptLink(fragment);
    if (read) {
      held.current = { read, since: Date.now() };
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${window.location.search}${withoutPromptLink(fragment)}`,
      );
    }
    const waiting = held.current;
    // A failed read of the previews decides nothing: the link waits for it.
    if (!waiting || delivering.current || !previews.isSuccess) return;
    const enabled = Boolean(
      previews.data?.some(
        (preview) => preview.id === PROMPT_LINKS_PREVIEW && preview.enabled,
      ),
    );
    if (!enabled || waiting.read.kind === 'empty') {
      held.current = null;
      return;
    }
    if (waiting.read.kind === 'too-long') {
      held.current = null;
      toastStore.show("This link's text is too long to open as a draft.");
      return;
    }
    const { draft } = waiting.read;
    if (draft.projectSlug && !projectsConfirmed) {
      const waited = Date.now() - waiting.since;
      if (projectsLoading || waited < PROJECT_LIST_WAIT_MS) {
        window.clearTimeout(listWait.current);
        if (!projectsLoading)
          listWait.current = window.setTimeout(
            () => setLooks((count) => count + 1),
            PROJECT_LIST_WAIT_MS - waited,
          );
        return;
      }
    }
    held.current = null;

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
    delivering.current = true;
    void openNewChatDraft(
      intent,
      () => showChatPageOrDock(() => setDockState(true)),
      COLD_LOAD_FRAMES,
    ).then((taken) => {
      delivering.current = false;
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
      // A link that arrived meanwhile has its turn.
      setLooks((count) => count + 1);
    });
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: each value is a reason to look again; `deliver` reads them.
  useEffect(() => {
    deliver();
  }, [location, looks, previews.isSuccess, projectsLoading, projectsConfirmed]);

  return null;
}
