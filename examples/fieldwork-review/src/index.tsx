import {
  type LayoutComponentProps,
  useApiBase,
  useNavigation,
} from '@kontourai/station-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState } from 'react';
import { LaunchCard, ReviewCard, RunsCard } from './components';
import {
  reviewedOutputKey,
  useCloseReview,
  useLaunchRun,
  useOpenedRunCleanup,
  useOpenReview,
  useReviewedOutput,
  useRuns,
} from './hooks';
import './fieldwork-review.css';

function EmptyProject() {
  return (
    <main
      className="fieldwork-review fieldwork-review--empty"
      data-testid="fieldwork-no-project"
    >
      <h2>Fieldwork Review</h2>
      <p>
        Open this layout inside a Project to keep its files and reviews there.
      </p>
    </main>
  );
}

function ProjectHeader({ projectSlug }: { projectSlug: string }) {
  return (
    <section
      className="fieldwork-review__intro"
      aria-labelledby="fieldwork-title"
    >
      <div>
        <p className="fieldwork-review__eyebrow">Project application</p>
        <h2 id="fieldwork-title">Fieldwork Review</h2>
        <p>Choose files in this Project, then review what Fieldwork found.</p>
      </div>
      <span className="fieldwork-review__project">
        <span className="fieldwork-review__sr-only">Selected project: </span>
        {projectSlug}
      </span>
    </section>
  );
}

function useReviewState() {
  const [taskPath, setTaskPath] = useState('task.json');
  const [sourcePath, setSourcePath] = useState('source.txt');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [openedRunId, setOpenedRunId] = useState<string | null>(null);
  const [reviewUrl, setReviewUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const selectRun = useCallback((runId: string | null) => {
    setSelectedRunId(runId);
    setOpenedRunId(null);
    setReviewUrl(null);
  }, []);
  return {
    notice,
    openedRunId,
    reviewUrl,
    selectRun,
    selectedRunId,
    setNotice,
    setOpenedRunId,
    setReviewUrl,
    setSelectedRunId,
    setSourcePath,
    setTaskPath,
    sourcePath,
    taskPath,
  };
}

function useProjectReviewModel(apiBase: string, projectSlug: string) {
  const context = useMemo(
    () => ({ apiBase, projectSlug }),
    [apiBase, projectSlug],
  );
  const client = useQueryClient();
  const state = useReviewState();
  const { selectRun, setNotice } = state;
  const runs = useRuns(context, state.selectedRunId, selectRun);
  const launch = useLaunchRun(
    context,
    state.taskPath,
    state.sourcePath,
    (run) => {
      selectRun(run.id);
      setNotice('Review created. Open it when ready.');
    },
  );
  const open = useOpenReview(context, (runId, url) => {
    state.setSelectedRunId(runId);
    state.setOpenedRunId(runId);
    state.setReviewUrl(url);
    // The review itself appears; it needs no message as well.
  });
  const closedRunId = useRef<string | null>(null);
  const close = useCloseReview(context, (runId) => {
    closedRunId.current = runId;
    state.setOpenedRunId(null);
    state.setReviewUrl(null);
    setNotice('Review closed. It stays in this Project.');
  });
  const output = useReviewedOutput(context, state.selectedRunId);
  useOpenedRunCleanup(context, state.openedRunId, closedRunId);
  const selectedRun =
    runs.data?.find((run) => run.id === state.selectedRunId) ?? null;
  /** Start one action with the outcome of the last one cleared. */
  const begin = (action: () => void) => {
    setNotice(null);
    for (const mutation of [launch, open, close])
      if (!mutation.isPending) mutation.reset();
    if (output.error)
      void client.resetQueries({
        queryKey: reviewedOutputKey(context, state.selectedRunId),
      });
    action();
  };
  return {
    ...state,
    begin,
    close,
    launch,
    open,
    output,
    runs,
    selectedRun,
  };
}

type ReviewModel = ReturnType<typeof useProjectReviewModel>;

function ReviewWorkspace({ model }: { model: ReviewModel }) {
  const run = model.selectedRun;
  return (
    <section
      className="fieldwork-review__workspace"
      aria-label="Fieldwork reviews"
    >
      <RunsCard
        error={model.runs.error}
        loading={model.runs.isLoading}
        refresh={() => void model.runs.refetch()}
        runs={model.runs.data}
        selectedRunId={model.selectedRunId}
        selectRun={(runId) => model.begin(() => model.selectRun(runId))}
      />
      <ReviewCard
        checkOutput={() => model.begin(() => void model.output.refetch())}
        checkingOutput={model.output.isFetching}
        outputError={model.output.error}
        outputAvailable={model.output.data?.available === true}
        close={() => run && model.begin(() => model.close.mutate(run.id))}
        closePending={model.close.isPending}
        error={model.open.error || model.close.error}
        notice={model.notice}
        open={() => run && model.begin(() => model.open.mutate(run.id))}
        openPending={model.open.isPending}
        reviewUrl={model.reviewUrl}
        selectedRun={model.selectedRun}
      />
    </section>
  );
}

function ProjectReview({
  apiBase,
  projectSlug,
}: {
  apiBase: string;
  projectSlug: string;
}) {
  const model = useProjectReviewModel(apiBase, projectSlug);
  return (
    <main
      className="fieldwork-review"
      data-testid="fieldwork-review"
      data-reviewing={model.reviewUrl ? '' : undefined}
    >
      <ProjectHeader projectSlug={projectSlug} />
      <LaunchCard
        error={model.launch.error}
        pending={model.launch.isPending}
        sourcePath={model.sourcePath}
        taskPath={model.taskPath}
        setSourcePath={model.setSourcePath}
        setTaskPath={model.setTaskPath}
        submit={(event) => {
          event.preventDefault();
          model.begin(() => model.launch.mutate());
        }}
      />
      <ReviewWorkspace model={model} />
    </main>
  );
}

export function FieldworkReview(_props: LayoutComponentProps) {
  const { apiBase } = useApiBase();
  const navigation = useNavigation();
  const projectSlug = navigation.selectedProject ?? null;
  return projectSlug ? (
    <ProjectReview
      key={JSON.stringify([apiBase, projectSlug])}
      apiBase={apiBase}
      projectSlug={projectSlug}
    />
  ) : (
    <EmptyProject />
  );
}

export const components = {
  'fieldwork-review-main': FieldworkReview,
};

export default FieldworkReview;
