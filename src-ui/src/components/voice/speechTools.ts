import {
  type ApiRequestScope,
  downloadMediaTools,
  getMediaToolsStatus,
  type MediaToolComponent,
  type MediaToolsStatus,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import {
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useSettledWrite } from '../../hooks/useSettledWrite';

export const SPEECH_COMPONENTS: Record<MediaToolComponent, string> = {
  'speech-model': 'Parakeet · English',
  'speech-runtime': 'Sherpa ONNX',
  ffmpeg: 'FFmpeg',
};
export type SpeechTool = MediaToolsStatus['components'][number];

/**
 * What one Station said about its speech tools. `restricted` is this person
 * not being its operator: it says nothing about whether the tools are there,
 * and dictation does not need that role.
 */
type SpeechToolsAnswer =
  | { access: 'operator'; tools: MediaToolsStatus['components'] }
  | { access: 'restricted' | 'preview-off' };

export type SpeechReadiness =
  | { status: 'loading' }
  | { status: 'unreachable' }
  | { status: 'restricted' }
  | { status: 'preview-off' }
  | { status: 'incomplete' }
  | { status: 'ready'; tools: readonly SpeechTool[] }
  | { status: 'unsupported'; tools: readonly SpeechTool[]; platform: string }
  | {
      status: 'installing';
      tools: readonly SpeechTool[];
      received: number;
      total: number;
    }
  | {
      status: 'needs-setup' | 'failed';
      tools: readonly SpeechTool[];
      missing: MediaToolComponent[];
      bytes: number;
    };

const toolsKey = (scope: ApiRequestScope) => [
  'media-tools',
  scope.authorityKey,
];
const isDownloading = (tool: SpeechTool) =>
  tool.resolution.status === 'needs-consent' &&
  Boolean(tool.progress) &&
  !tool.failure;

/** The one status read, for Providers, Voice settings and the microphone. */
export function speechToolsQuery(scope: ApiRequestScope) {
  return queryOptions({
    queryKey: toolsKey(scope),
    queryFn: async ({ signal }): Promise<SpeechToolsAnswer> => {
      try {
        const { components } = await getMediaToolsStatus(scope.apiBase, {
          requestScope: scope,
          signal,
        });
        return { access: 'operator', tools: components };
      } catch (error) {
        if (error instanceof StationHttpError) {
          if (error.status === 403) return { access: 'restricted' };
          if (error.code === 'feature_preview_disabled')
            return { access: 'preview-off' };
        }
        throw error;
      }
    },
    retry: false,
    // A paused check would answer, and start a microphone, on reconnect.
    networkMode: 'always',
  });
}

/** For a press: a recent answer will do, unless a later check failed. */
export function freshSpeechTools(scope: ApiRequestScope) {
  return queryOptions({
    ...speechToolsQuery(scope),
    staleTime: ({ state }) => (state.status === 'error' ? 0 : 5 * 60_000),
  });
}

export function speechReadiness(answer: SpeechToolsAnswer): SpeechReadiness {
  if (answer.access !== 'operator') return { status: answer.access };
  const { tools } = answer;
  const missing: MediaToolComponent[] = [];
  let bytes = 0;
  let failed = false;
  let received = 0;
  let total = 0;
  for (const id of Object.keys(SPEECH_COMPONENTS) as MediaToolComponent[]) {
    const tool = tools.find((row) => row.component === id);
    if (!tool) return { status: 'incomplete' };
    const { resolution } = tool;
    if (resolution.status === 'unsupported-platform')
      return { status: 'unsupported', tools, platform: resolution.platform };
    if (resolution.status !== 'needs-consent') continue;
    if (isDownloading(tool)) {
      received += tool.progress?.receivedBytes ?? 0;
      total += tool.progress?.totalBytes ?? 0;
      continue;
    }
    missing.push(id);
    bytes += tool.bytes;
    failed ||= Boolean(tool.failure);
  }
  if (missing.length)
    return { status: failed ? 'failed' : 'needs-setup', tools, missing, bytes };
  return total
    ? { status: 'installing', tools, received, total }
    : { status: 'ready', tools };
}

/**
 * Readiness and its one consented download, for one Station authority. Both
 * are keyed by that authority and sent under it, so a confirmation given for
 * one Station is refused, not redirected, after a switch.
 */
export function useSpeechTools(
  scope: ApiRequestScope & { isCurrent?: () => boolean },
) {
  const client = useQueryClient();
  const query = useQuery({
    ...speechToolsQuery(scope),
    // Opening the surface always asks again; tools can change on the host.
    refetchOnMount: 'always',
    refetchInterval: ({ state }) =>
      !state.error &&
      state.data?.access === 'operator' &&
      state.data.tools.some(isDownloading)
        ? 1500
        : false,
  });
  const mutationKey = [...toolsKey(scope), 'download'];
  const start = useSettledWrite({
    write: async (missing: MediaToolComponent[]) => {
      await downloadMediaTools(
        scope.apiBase,
        { consent: true, components: missing },
        { requestScope: scope },
      );
      await client.invalidateQueries({ queryKey: toolsKey(scope) });
    },
    // A transfer is external. Look for the components the person chose,
    // never send a second download when the first answer was lost.
    readBack: async (missing) => {
      const { data, isError } = await query.refetch();
      if (isError || data?.access !== 'operator') return 'unknown';
      for (const component of missing) {
        const tool = data.tools.find((row) => row.component === component);
        if (!tool || tool.resolution.status === 'unsupported-platform')
          return 'unknown';
        if (tool.resolution.status !== 'ready' && !isDownloading(tool))
          return tool.failure ? 'untellable' : 'absent';
      }
      return 'applied';
    },
    isCurrent: scope.isCurrent,
    what: () => 'The speech download',
    verb: 'started',
  });
  // Keep the shared admission until the read confirms the download too.
  const install = useMutation({
    mutationKey,
    mutationFn: start.run,
    retry: false,
  });
  const deciding = start.state.kind === 'waited';
  const transfers = useIsMutating({ mutationKey });
  const starting = start.pending || (transfers > 0 && !deciding);
  const readiness: SpeechReadiness =
    query.isError && !starting
      ? { status: 'unreachable' }
      : query.data
        ? speechReadiness(query.data)
        : { status: 'loading' };
  return {
    readiness,
    checking: query.isFetching,
    starting,
    outcome: start.state,
    check: () => void query.refetch(),
    /** Exactly the components whose size was shown beside the button. */
    download: (missing: MediaToolComponent[]) => {
      // Two open surfaces share one admission.
      if (deciding || client.isMutating({ mutationKey }) === 0)
        install.mutate(missing);
    },
  };
}
