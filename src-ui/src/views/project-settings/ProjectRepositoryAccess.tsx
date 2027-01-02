import { useIntegrationStatusQuery } from '@kontourai/station-sdk';
import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { Button } from '../../components/Button';
import { GitHubSignInCard } from '../../components/GitHubSignInCard';
import { InlineLink } from '../../components/InlineLink';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { errorText } from '../../utils/errorText';

export function ProjectRepositoryAccess({
  authority,
  stationName,
  github,
}: {
  authority: ApiRequestScope;
  stationName: string;
  github: boolean;
}) {
  const data = useRepositoryAuthentication(authority, github);
  const { status } = data;
  return (
    <section
      className="project-repositories__access"
      aria-label={`Source and Station access on ${stationName}`}
    >
      <div className="project-repositories__heading">
        <h4>Source and Station access</h4>
        {github && (
          <Button
            variant="secondary"
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            Check sign-in
          </Button>
        )}
      </div>
      <p>Git may use a different SSH key or credential helper.</p>
      {github && (
        <AuthenticationFeedback data={data} stationName={stationName} />
      )}
      <AuthenticationFacts
        github={github}
        stationName={stationName}
        authentication={data.authentication}
        signIn={data.signIn}
      />
      {data.signIn === 'failed' && (
        <GitHubSignInCard
          authority={authority}
          stationName={stationName}
          title="Sign in to GitHub"
          onSignedIn={() => void data.status.refetch()}
        />
      )}
    </section>
  );
}

function useRepositoryAuthentication(
  authority: ApiRequestScope,
  github: boolean,
) {
  const status = useIntegrationStatusQuery(authority.apiBase, {
    requestScope: authority,
    keepPreviousData: false,
    includeGithubAuthentication: true,
    enabled: github,
  });
  // A Station from before sign-in details graduated refuses them while its
  // preview is off.
  const previewOff =
    status.error instanceof StationHttpError &&
    status.error.code === 'feature_preview_disabled';
  const authentication = !status.isError
    ? status.data?.connections.find(
        (connection) => connection.provider === 'github',
      )?.authentication
    : undefined;
  const signIn = authentication?.state ?? 'unknown';
  return {
    status,
    previewOff,
    authentication,
    signIn,
  };
}

function AuthenticationFeedback({
  data,
  stationName,
}: {
  data: ReturnType<typeof useRepositoryAuthentication>;
  stationName: string;
}) {
  const { status, previewOff } = data;
  return (
    <>
      {status.isPending ? (
        <SkeletonBlock
          count={1}
          label={`Checking GitHub sign-in on ${stationName}`}
        />
      ) : null}
      {previewOff && (
        <p className="project-sources__hint">
          Enable Repository sign-in details in Settings → Advanced → Feature
          previews on {stationName}.
        </p>
      )}
      {status.isError && !previewOff ? (
        <ErrorState
          variant="compact"
          title="GitHub sign-in details unavailable"
          description={
            status.error instanceof StationHttpError &&
            status.error.status === 403
              ? 'Only this Station’s operator can view its sign-in details.'
              : errorText(status.error)
          }
          action={
            <Button onClick={() => void status.refetch()}>
              Retry sign-in check
            </Button>
          }
        />
      ) : null}
    </>
  );
}

function AuthenticationFacts({
  github,
  stationName,
  authentication,
  signIn,
}: {
  github: boolean;
  stationName: string;
  authentication: ReturnType<
    typeof useRepositoryAuthentication
  >['authentication'];
  signIn: ReturnType<typeof useRepositoryAuthentication>['signIn'];
}) {
  return (
    <dl className="project-repositories__details">
      <dt>Credential location</dt>
      <dd>{stationName}</dd>
      {github ? (
        <>
          <dt>GitHub CLI sign-in</dt>
          <dd>
            {signIn === 'signed-in'
              ? 'Signed in'
              : signIn === 'failed'
                ? 'Needs attention'
                : 'Not confirmed'}
          </dd>
          <dt>Account</dt>
          <dd>
            <span>{authentication?.account ?? 'Not reported'}</span>
            {signIn === 'signed-in' ? (
              <>
                {' · '}
                <InlineLink
                  to="/customize/engines"
                  label="Manage the GitHub sign-in"
                >
                  Manage
                </InlineLink>
              </>
            ) : null}
          </dd>
          <dt>Reported token scopes</dt>
          <dd>
            {authentication?.scopes === undefined
              ? 'Not reported'
              : authentication.scopes.length
                ? authentication.scopes.join(', ')
                : 'None reported'}
          </dd>
          {authentication && (
            <>
              <dt>Checked</dt>
              <dd>{new Date(authentication.observedAt).toLocaleString()}</dd>
            </>
          )}
        </>
      ) : (
        <>
          <dt>Provider sign-in</dt>
          <dd>Not reported by this Station</dd>
        </>
      )}
      <dt>Repository permissions</dt>
      <dd>Not checked by this sign-in check</dd>
    </dl>
  );
}
