import { useGitReadiness } from '@kontourai/station-sdk/engine-setup';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import {
  GitHubSignOut,
  useGitHubAccount,
} from '../../components/GitHubAccount';
import { GitHubSignInCard } from '../../components/GitHubSignInCard';
import { CopyCommand } from '../../components/git-install/CopyCommand';
import { HasInstallerEnded } from '../../components/git-install/GitMissingCard';
import { useGitInstall } from '../../components/git-install/useGitInstall';
import {
  GitHubToolBar,
  GitHubToolDetails,
  sizeWords,
} from '../../components/github-tool/GitHubToolSetup';
import { useGitHubToolSetup } from '../../components/github-tool/useGitHubToolSetup';
import { ForgeMark } from '../../components/icons/ForgeMark';
import { BranchGlyph } from '../../components/icons/Glyph';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../../components/state/AttachedNotice';
import type { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import '../../components/git-install/GitInstall.css';
import './StationTools.css';

type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

/**
 * What stands beside the engines on the computer Station runs on, each with its
 * state and the one thing to do about it. Only for the Station operator: the
 * host answers nobody else, and then there is no section.
 */
export function StationTools({
  scope,
  stationName,
}: {
  scope: Scope;
  stationName: string;
}) {
  const { query, arrived } = useGitReadiness(scope);
  // The host refuses anyone but the operator; an older one knows neither.
  if (!query.isSuccess || !query.data) return null;
  return (
    <div className="engines-page__group station-tools">
      <PageGroup
        label={`Tools on ${stationName}`}
        description="What Station and your agents use beside the engines"
      >
        <PageGroupList>
          <GitRow
            scope={scope}
            plan={query.data.install}
            ready={query.data.ready}
            onArrived={() => {
              arrived();
              void query.refetch();
            }}
          />
          <GitHubRow scope={scope} stationName={stationName} />
        </PageGroupList>
      </PageGroup>
    </div>
  );
}

/**
 * One tool: a row as high as an engine's, its state beside its name and its
 * button at the end, on a phone too. What happens or needs reading stands under
 * the row, and only then.
 */
function ToolRow({
  icon,
  name,
  description,
  status,
  control,
  notice = null,
  children,
}: {
  icon: ReactNode;
  name: string;
  description: ReactNode;
  status: ReactNode;
  control?: ReactNode;
  notice?: AttachedNoticeMessage | null;
  children?: ReactNode;
}) {
  return (
    <div className="station-tools__tool">
      <PageRow
        className="page-row--control-inline"
        icon={icon}
        title={name}
        description={description}
        tag={status}
        control={control}
      />
      {children ? <div className="station-tools__more">{children}</div> : null}
      <AttachedNotice notice={notice} className="station-tools__notice" />
    </div>
  );
}

function GitRow({
  scope,
  plan,
  ready,
  onArrived,
}: {
  scope: Scope;
  plan: Parameters<typeof useGitInstall>[0]['plan'];
  ready: boolean;
  onArrived: () => void;
}) {
  const git = useGitInstall({ scope, plan, ready, onArrived });
  const [clearing, setClearing] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const stepsId = useId();
  const row = {
    icon: <BranchGlyph className="station-tools__mark" />,
    name: 'Git',
    description: 'Keeps track of what changes in your Projects',
  };
  if (ready && !git.running)
    return (
      <ToolRow
        {...row}
        status={<StatusChip tone="positive">Installed</StatusChip>}
      />
    );
  return (
    <>
      <ToolRow
        {...row}
        // What comes with it is said before the press.
        description={
          <>
            {git.comesWith ?? row.description}
            {git.command ? (
              <>
                {' '}
                <DisclosureToggle
                  expanded={showSteps}
                  onToggle={() => setShowSteps((value) => !value)}
                  controls={stepsId}
                >
                  What will run
                </DisclosureToggle>
              </>
            ) : null}
          </>
        }
        status={
          git.waiting ? (
            <StatusChip tone="active" running role="status">
              {git.waitingLabel}
            </StatusChip>
          ) : (
            <StatusChip tone="caution">Not installed</StatusChip>
          )
        }
        control={
          git.unclear ? (
            <Button size="sm" onClick={() => setClearing(true)}>
              It has ended
            </Button>
          ) : git.waiting ? (
            <Button size="sm" pending={git.stopping} onClick={git.stop}>
              {git.stopLabel}
            </Button>
          ) : (
            <Button size="sm" pending={git.isAsking} onClick={git.press}>
              {git.label}
            </Button>
          )
        }
        notice={git.notice}
      >
        {showSteps && git.command ? (
          <span id={stepsId} className="git-install__command">
            <code>{git.command}</code>
            <CopyCommand text={git.command} />
          </span>
        ) : null}
      </ToolRow>
      <HasInstallerEnded
        isOpen={clearing}
        onClose={() => setClearing(false)}
        git={git}
      />
    </>
  );
}

function GitHubRow({
  scope,
  stationName,
}: {
  scope: Scope;
  stationName: string;
}) {
  const account = useGitHubAccount(scope);
  /** The sign-in stands open under the row. */
  const [signingIn, setSigningIn] = useState(false);
  /** It was fetched from here, so the sign-in follows by itself. */
  const [pressed, setPressed] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const detailsId = useId();
  const tool = useGitHubToolSetup({
    authority: scope,
    stationName,
    onReady: () => {
      account.refresh();
      if (pressed) setSigningIn(true);
    },
  });
  const { login } = account;
  if (tool.state === 'asking' || tool.state === 'none') return null;
  const row = {
    icon: <ForgeMark forge="github" className="station-tools__mark" />,
    name: 'GitHub',
    description: 'Your repositories, pull requests and issues',
  };
  if (tool.state === 'missing')
    return (
      <ToolRow
        {...row}
        description={
          <>
            {sizeWords(tool.bytes)}{' '}
            <DisclosureToggle
              expanded={showDetails}
              onToggle={() => setShowDetails((value) => !value)}
              controls={detailsId}
            >
              Details
            </DisclosureToggle>
          </>
        }
        status={
          tool.isFetching ? (
            <StatusChip tone="active" running role="status">
              Getting it…
            </StatusChip>
          ) : (
            <StatusChip tone="neutral">Not set up</StatusChip>
          )
        }
        control={
          tool.isFetching ? (
            <Button size="sm" pending={tool.isStopping} onClick={tool.stop}>
              Stop
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => {
                setPressed(true);
                tool.fetch();
              }}
            >
              {tool.label}
            </Button>
          )
        }
        notice={tool.notice}
      >
        {tool.received !== undefined || showDetails ? (
          <>
            {tool.received !== undefined ? <GitHubToolBar tool={tool} /> : null}
            {showDetails ? (
              <GitHubToolDetails
                id={detailsId}
                version={tool.version}
                stationName={stationName}
              />
            ) : null}
          </>
        ) : null}
      </ToolRow>
    );
  if (login)
    return (
      <ToolRow
        {...row}
        description={`Signed in as ${login}`}
        status={<StatusChip tone="positive">Signed in</StatusChip>}
        control={
          <GitHubSignOut
            authority={scope}
            stationName={stationName}
            login={login}
            onSignedOut={account.refresh}
          />
        }
      />
    );
  return (
    <ToolRow
      {...row}
      status={
        account.isPending ? undefined : (
          <StatusChip tone="neutral">
            {login === undefined ? 'Not checked' : 'Signed out'}
          </StatusChip>
        )
      }
      control={
        account.isPending ? undefined : signingIn ? (
          <Button size="sm" onClick={() => setSigningIn(false)}>
            Close
          </Button>
        ) : (
          <Button size="sm" onClick={() => setSigningIn(true)}>
            Sign in
          </Button>
        )
      }
    >
      {signingIn ? (
        <GitHubSignInCard
          authority={scope}
          stationName={stationName}
          title="Sign in to GitHub"
          startNow
          onSignedIn={() => {
            setSigningIn(false);
            account.refresh();
          }}
        />
      ) : null}
    </ToolRow>
  );
}
