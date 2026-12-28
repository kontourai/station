import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useNavigationActions } from '../contexts/NavigationContext';
import { useProjects } from '../contexts/ProjectsContext';
import { toastStore } from '../contexts/ToastContext';
import { type NewChatIntent, openNewChatDraft } from '../lib/newChatIntent';
import { PROJECT_LIST_WAIT_MS, PROMPT_LINKS_PREVIEW } from '../lib/promptLink';
import { showChatPageOrDock } from './chat-placement';
import type { HeldPromptLink } from './PromptLinkHost';

/**
 * A link is usually the first thing a page loads, so the dock may still be
 * starting when the link is read: wait about ten seconds of frames for it.
 */
const COLD_LOAD_FRAMES = 600;

/** A docked draft shows about this many lines before the rest scrolls. */
const VISIBLE_DRAFT_LINES = 2;

/**
 * Opens the draft one held link carries, once the previews have been read, the
 * Project list can say whether it has the link's Project, and a dock has taken
 * the draft. Then it calls `onSettled`, whatever became of the link.
 *
 * The draft goes to the dock as a request that fills only an empty draft and
 * never starts (`startWithDefault` is never set here), so whatever the link
 * says, the person presses Start.
 */
export default function PromptLinkDelivery({
  link,
  onSettled,
}: {
  link: HeldPromptLink;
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
  const decided = useRef<HeldPromptLink | null>(null);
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
      if (!taken)
        toastStore.show("Couldn't open Chat. Open the link again.", {
          tone: 'error',
        });
      else if (kept)
        toastStore.show(
          'Kept your open draft. Clear it, then open the link again.',
          { tone: 'warning' },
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
            { tone: 'warning' },
          );
        else if (draft.cleaned)
          toastStore.show(
            "Hidden characters or long gaps were removed from this link's text.",
            { tone: 'warning' },
          );
        else if (long)
          toastStore.show(
            `This link's draft has ${lines} lines. Read all of it before you start.`,
            { tone: 'warning' },
          );
        if (draft.projectUnreadable || (draft.projectSlug && !project))
          toastStore.show(
            "Couldn't use the link's Project. Choose one in the draft.",
            { tone: 'warning' },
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
