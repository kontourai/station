import { useGitReadiness } from '@kontourai/station-sdk/engine-setup';
import { useState } from 'react';
import { Button } from '../../components/Button';
import {
  GitHubSignOut,
  useGitHubAccount,
} from '../../components/GitHubAccount';
import { GitHubSignInCard } from '../../components/GitHubSignInCard';
import { GitInstallMore } from '../../components/git-install/GitMissingCard';
import { useGitInstall } from '../../components/git-install/useGitInstall';
import { GitHubToolProgress } from '../../components/github-tool/GitHubToolSetup';
import { useGitHubToolSetup } from '../../components/github-tool/useGitHubToolSetup';
import { ForgeMark } from '../../components/icons/ForgeMark';
import { BranchGlyph } from '../../components/icons/Glyph';
import { PageGroup, PageGroupList } from '../../components/PageGroup';
import { PageRow } from '../../components/PageRow';
import { StatusChip } from '../../components/StatusChip';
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
    <div className="engines-page__group station-tools" id="tools">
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
  const missing = !ready || git.running;
  return (
    <PageRow
      icon={<BranchGlyph className="station-tools__mark" />}
      title="Git"
      description="Keeps track of what changes in your Projects"
      status={
        git.waiting ? (
          <StatusChip tone="active" running role="status">
            {git.waitingLabel}
          </StatusChip>
        ) : missing ? (
          <StatusChip tone="caution">Not installed</StatusChip>
        ) : (
          <StatusChip tone="positive">Installed</StatusChip>
        )
      }
      control={
        !missing ? undefined : git.unclear ? (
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
    >
      {missing ? (
        <div className="station-tools__more">
          <GitInstallMore
            git={git}
            clearing={clearing}
            onCleared={() => setClearing(false)}
          />
        </div>
      ) : null}
    </PageRow>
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
    title: 'GitHub',
    description: 'Your repositories, pull requests and issues',
  };
  if (tool.state === 'missing')
    return (
      <PageRow
        {...row}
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
      >
        <div className="station-tools__more">
          <GitHubToolProgress tool={tool} stationName={stationName} />
        </div>
      </PageRow>
    );
  if (login)
    return (
      <PageRow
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
    <PageRow
      {...row}
      status={
        account.isPending ? undefined : login === undefined ? (
          <StatusChip tone="neutral">Not checked</StatusChip>
        ) : (
          <StatusChip tone="neutral">Signed out</StatusChip>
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
        <div className="station-tools__more">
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
        </div>
      ) : null}
    </PageRow>
  );
}
