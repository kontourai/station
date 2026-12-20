import {
  type ApiRequestScope,
  downloadMediaTools,
  getMediaToolsStatus,
  type MediaToolComponent,
  type MediaToolsStatus,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Button } from '../../components/Button';
import { InlineLink } from '../../components/InlineLink';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { ErrorState, Skeleton } from '../../components/state';
import { useOptionalVoiceProviderContext } from '../../contexts/VoiceProviderContext';
import { settingsDeepLinkUrl } from '../settings/settings-deep-link';

import { SpeechEndpointSetup } from './SpeechEndpoint';

const components: Record<MediaToolComponent, string> = {
  'speech-model': 'Parakeet · English',
  'speech-runtime': 'Sherpa ONNX',
  ffmpeg: 'FFmpeg',
};
const size = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;
type Tool = MediaToolsStatus['components'][number];

function statusText(tool: Tool) {
  const resolution = tool.resolution;
  if (resolution.status === 'ready')
    return resolution.origin === 'host'
      ? 'Already on host'
      : 'Installed by Station';
  if (resolution.status === 'unsupported-platform')
    return `Unavailable on ${resolution.platform}`;
  if (tool.failure) return 'Download failed';
  if (tool.progress)
    return `${size(tool.progress.receivedBytes)} of ${size(tool.progress.totalBytes)}`;
  return size(tool.bytes);
}

function LocalSpeechTools({ scope }: { scope: ApiRequestScope }) {
  const status = useQuery({
    queryKey: ['media-tools', scope.authorityKey],
    queryFn: ({ signal }) =>
      getMediaToolsStatus(scope.apiBase, { requestScope: scope, signal }),
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      !query.state.error &&
      query.state.data?.components.some(
        (tool) => tool.progress && !tool.failure,
      )
        ? 1500
        : false,
  });
  const install = useMutation({
    mutationFn: (missing: MediaToolComponent[]) =>
      downloadMediaTools(
        scope.apiBase,
        { consent: true, components: missing },
        { requestScope: scope },
      ),
    retry: false,
    onSettled: async () => {
      await status.refetch();
    },
  });
  if (status.error instanceof StationHttpError && status.error.status === 403)
    return (
      <PageRow
        label="Station speech"
        description="Ask the Station operator to manage speech downloads."
      />
    );
  if (status.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t check speech downloads"
        action={<Button onClick={() => void status.refetch()}>Retry</Button>}
      />
    );
  if (!status.data) return <Skeleton variant="line" />;
  const tools = status.data.components;
  const missing: MediaToolComponent[] = [];
  let bytes = 0;
  for (const id of Object.keys(components) as MediaToolComponent[]) {
    const tool = tools.find((row) => row.component === id);
    if (!tool)
      return (
        <PageRow
          label="Incomplete speech information"
          control={
            <Button onClick={() => void status.refetch()}>Check again</Button>
          }
        />
      );
    if (
      tool.resolution.status === 'needs-consent' &&
      (!tool.progress || tool.failure)
    ) {
      missing.push(id);
      bytes += tool.bytes;
    }
  }
  const supported = tools.every(
    (tool) => tool.resolution.status !== 'unsupported-platform',
  );
  const ready = tools.every((tool) => tool.resolution.status === 'ready');
  return (
    <>
      <PageGroupList as="ul">
        {tools.map((tool) => (
          <PageRow
            as="li"
            key={tool.component}
            label={
              components[tool.component as MediaToolComponent] ?? tool.component
            }
            description={tool.version}
            status={statusText(tool)}
          />
        ))}
      </PageGroupList>
      {install.isError && !ready && (
        <ErrorState
          variant="compact"
          title="Couldn’t confirm the download"
          description="Check the component status before trying again."
        />
      )}
      <PageRow
        label={ready ? 'Ready for dictation' : 'Station speech'}
        description="Audio goes to this Station for transcription. Downloads also serve Walkthroughs."
        control={
          supported && missing.length ? (
            <Button
              disabled={install.isPending || status.isFetching}
              onClick={() => install.mutate(missing)}
            >
              {install.isPending
                ? 'Starting download…'
                : `Download ${size(bytes)} on this Station`}
            </Button>
          ) : (
            <Button
              disabled={status.isFetching}
              onClick={() => void status.refetch()}
            >
              Check again
            </Button>
          )
        }
      />
    </>
  );
}

export function SpeechServices({
  scope,
  local,
}: {
  scope?: ApiRequestScope;
  local: boolean;
}) {
  const voice = useOptionalVoiceProviderContext();
  return (
    <PageGroup label="Speech services" id="speech-services">
      <PageRow
        label="Voice on this device"
        description={[
          voice?.activeSTT?.name ?? 'No input service',
          voice?.activeTTS?.name ?? 'No playback service',
        ].join(' → ')}
        to={settingsDeepLinkUrl({ view: 'voice', highlight: 'speech-to-text' })}
      />
      {voice && scope && <SpeechEndpointSetup scope={scope} voice={voice} />}
      {!local ? (
        <PageRow
          label="Station speech"
          description="Enable the local speech preview to check or download tools."
          control={
            <InlineLink to="/settings?view=feature-previews&highlight=feature-previews">
              Feature previews
            </InlineLink>
          }
        />
      ) : scope ? (
        <LocalSpeechTools scope={scope} />
      ) : (
        <PageRow label="Reconnect to check speech tools" />
      )}
    </PageGroup>
  );
}
