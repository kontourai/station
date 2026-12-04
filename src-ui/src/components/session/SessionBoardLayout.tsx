import {
  useBoardAvailabilityQuery,
  useDeleteProjectLayoutMutation,
} from '@kontourai/station-sdk';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { ConsoleBoardView } from '../../views/ConsoleBoardView';
import { Button } from '../Button';
import { StatusPill } from '../StatusPill';
import './SessionBoardLayout.css';

/**
 * Layout adapter for the `session-board` layout type. Kept as its own
 * adapter file (the stable swap point noted at archive#586's filing) rather than
 * inlining board logic into `layoutRegistry.ts` directly — the layout
 * `type: 'session-board'` string and the `/session-board` route are left
 * unchanged (persisted project-layout config compatibility; renaming a
 * persisted layout `type` is a separate, un-scoped migration), but the
 * component it mounts is now the Board Workspace Pane's standalone
 * placement host (`ConsoleBoardView` -> `BoardWorkspacePane` ->
 * `@kontourai/station-board-pane`'s `ConsoleBoardPane`, which mounts
 * `@kontourai/console-ui`'s published `BoardView`; archive#4142) —
 * the bespoke `SessionBoardView` this file used to adapt is deleted (roadmap
 * archive#586, part of epic archive#580, S6; see `docs/design/work-plane-composition.md`
 * Decisions 5-7).
 *
 * A project with no Builder run is not offered this view (the layout catalog
 * hides it). A link that already exists shows only a notice that says what the
 * view needs and lets the person remove it; the board is not mounted under it,
 * so the state has one look.
 */
export function SessionBoardLayout({
  projectSlug,
  layoutSlug,
}: {
  projectSlug: string;
  layoutSlug: string;
  config: Record<string, unknown>;
}) {
  const { data: availability } = useBoardAvailabilityQuery(projectSlug);
  const { setProject } = useNavigationActions();
  const removeView = useDeleteProjectLayoutMutation(projectSlug, {
    onSuccess: () => setProject(projectSlug),
  });
  if (availability && !availability.hasBuilderRun) {
    return (
      <div className="session-board-layout__notice">
        <StatusPill tone="neutral">Needs a Builder run</StatusPill>
        <Button
          variant="secondary"
          size="sm"
          disabled={removeView.isPending}
          onClick={() => removeView.mutate(layoutSlug)}
        >
          Remove view
        </Button>
        {removeView.isError ? (
          <StatusPill tone="negative">Couldn't remove it</StatusPill>
        ) : null}
      </div>
    );
  }
  return (
    <ConsoleBoardView projectSlug={projectSlug} requireBuilderRun={false} />
  );
}
