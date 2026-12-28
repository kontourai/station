import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useId, useState } from 'react';
import { Button } from '../Button';
import { DisclosureToggle } from '../DisclosureToggle';
import { InlineLink } from '../InlineLink';
import { PageGroupList } from '../PageGroup';
import { PageRow } from '../PageRow';
import { writeWords } from '../SettledOutcome';
import { ErrorState, Skeleton } from '../state';
import { writeNotice } from '../writeNotice';
import {
  SPEECH_COMPONENTS,
  type SpeechTool,
  useSpeechTools,
} from './speechTools';

const START_WORDS = writeWords('Started', 'Starting', 'Start');
const size = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;

function statusText(tool: SpeechTool) {
  const { resolution } = tool;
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

/**
 * Whether the named Station can transcribe, and the one next step. Providers,
 * Voice settings and the microphone's setup all render this. Reading the
 * status starts nothing; only the download button does.
 */
interface Props {
  scope: ApiRequestScope;
  station: string;
  /** Lists the components without a disclosure, on the management page. */
  detailed?: boolean;
}

export function SpeechReadiness(props: Props) {
  return <StationSpeech key={props.scope.authorityKey} {...props} />;
}

function StationSpeech({ scope, station, detailed = false }: Props) {
  const tools = useSpeechTools(scope);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { readiness } = tools;
  const again = (
    <Button disabled={tools.checking} onClick={tools.check}>
      Check again
    </Button>
  );
  if (readiness.status === 'loading') return <Skeleton variant="line" />;
  if (readiness.status === 'unreachable')
    return (
      <ErrorState
        variant="compact"
        title={`Couldn’t check speech on ${station}`}
        action={<Button onClick={tools.check}>Retry</Button>}
      />
    );
  if (readiness.status === 'restricted')
    return (
      <PageRow
        label={`Speech on ${station}`}
        description="You can dictate if speech is set up. Only the operator can check or download it."
      />
    );
  if (readiness.status === 'preview-off')
    return (
      <PageRow
        label={`Local speech is off on ${station}`}
        control={
          <InlineLink
            to="/settings?view=feature-previews&highlight=feature-previews"
            className="button button--secondary"
          >
            Feature previews
          </InlineLink>
        }
      />
    );
  if (readiness.status === 'incomplete')
    return <PageRow label="Incomplete speech information" control={again} />;

  const list = (
    <PageGroupList as="ul">
      {readiness.tools.map((tool) => (
        <PageRow
          as="li"
          key={tool.component}
          label={
            SPEECH_COMPONENTS[
              tool.component as keyof typeof SPEECH_COMPONENTS
            ] ?? tool.component
          }
          description={tool.version}
          status={statusText(tool)}
        />
      ))}
    </PageGroupList>
  );
  const summary = {
    ready: {
      label: 'Ready for dictation',
      description: `Parakeet model, English only, on ${station}.`,
    },
    unsupported: {
      label: `${station} can’t transcribe`,
      description: 'Choose another service or connect to a different Station.',
    },
    installing: {
      label: `Downloading to ${station}`,
      description: 'You can close this page. The download continues.',
    },
    'needs-setup': {
      label: `Set up speech on ${station}`,
      description:
        'Parakeet speech model for English, with shared media tools.',
    },
    failed: {
      label: `Download to ${station} failed`,
      description: 'Nothing retries on its own.',
    },
  }[readiness.status];
  return (
    <>
      {detailed && list}
      <PageRow
        label={summary.label}
        description={summary.description}
        notice={
          'missing' in readiness
            ? writeNotice(tools.outcome, START_WORDS)
            : null
        }
        status={
          readiness.status === 'installing' ? (
            <span role="status">
              {size(readiness.received)} of {size(readiness.total)}
            </span>
          ) : undefined
        }
        control={
          'missing' in readiness ? (
            <Button
              disabled={tools.starting || tools.checking}
              onClick={() => tools.download(readiness.missing)}
            >
              {`${readiness.status === 'failed' ? 'Retry' : 'Download'} ${size(readiness.bytes)} on ${station}`}
            </Button>
          ) : readiness.status === 'installing' ? undefined : (
            again
          )
        }
      />
      {!detailed && (
        <>
          <DisclosureToggle
            expanded={open}
            controls={listId}
            onToggle={() => setOpen(!open)}
          >
            Speech components
          </DisclosureToggle>
          <div id={listId} hidden={!open}>
            {open && list}
          </div>
        </>
      )}
    </>
  );
}
