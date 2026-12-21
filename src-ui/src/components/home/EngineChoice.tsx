import type { ACPEngineInstallRecipe } from '@kontourai/station-contracts/acp';
import { useEngineInstallTerminal } from '@kontourai/station-sdk/engine-setup';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useSystemStatus } from '../../hooks/useSystemStatus';
import { useLocale } from '../../i18n/LocaleContext';
import { useUiMessages } from '../../i18n/UiMessages';
import { Button } from '../Button';
import { EngineInstallHint } from '../engine-install/EngineInstallHint';
import {
  InstalledButNotFound,
  LookingForEngine,
  SETTINGS_UNREADABLE_LINE,
} from '../engine-install/InstalledButNotFound';
import { AgentIcon } from '../icons/AgentIcon';
import { DownloadGlyph, LockGlyph } from '../icons/Glyph';
import './EngineChoice.css';
import './HomeSlotNarrow.css';
import { type InstallCheckState, useWatchInstall } from './install-check';

/** The two engines Station installs itself, through its own reviewed recipes. */
export interface NativeInstallEngine {
  id: 'claude' | 'codex';
  name: string;
}

const NATIVE_ENGINES = [
  {
    id: 'claude',
    name: 'Claude Code',
    blurb: 'Use your Claude subscription or an Anthropic API key.',
    operatorLine: 'Installs with one command in Station’s terminal',
  },
  {
    id: 'codex',
    name: 'Codex',
    blurb: 'Use your ChatGPT plan or an OpenAI API key.',
    operatorLine: 'Needs Node.js',
  },
] as const;

type NativeEngine = (typeof NATIVE_ENGINES)[number];
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

interface InstallState {
  /**
   * Whose install this is. The Station operator may run it; anyone else is
   * told what to run on the computer. The host answers a viewer who is not the
   * operator with no data, and that is the whole signal. Until it answers (or
   * when it cannot be asked) the card is neither: Install stays inert, so an
   * unconfirmed person is never offered a start, and the command a viewer
   * would copy does not flash by for an operator.
   */
  access: 'unknown' | 'operator' | 'viewer';
  /** An installer is running on the host now: the button reopens its view. */
  running: boolean;
  /** The last installer exited 0: what Station found afterwards still stands. */
  finishedWell: boolean;
  /**
   * The installer read failed (not a refusal): whose install this is is
   * unknown, so the card says it couldn’t check and offers to ask again.
   */
  readError: boolean;
}

/** What the card can ask of a failed installer read: ask again. */
interface ReadRetry {
  onRetryRead: () => void;
  retryPending: boolean;
}

function ScopedNativeCard({
  scope,
  installCheck,
  ...props
}: {
  engine: NativeEngine;
  scope: Scope;
  recipe: ACPEngineInstallRecipe | undefined;
  statusLoaded: boolean;
  hostName: string;
  installCheck: InstallCheckState;
  onInstall: (engine: NativeInstallEngine) => void;
}) {
  const { query } = useEngineInstallTerminal(props.engine.id, scope);
  const terminal = query.data?.terminal;
  const status = terminal?.status;
  // Home watches the install, so a finish is looked for once whether or not
  // the dialog that shows it is still open.
  useWatchInstall(
    { loaded: query.isSuccess && query.data !== null, terminal },
    () => installCheck.look(props.engine.id),
  );
  return (
    <NativeCard
      {...props}
      installCheck={installCheck}
      state={{
        access: !query.isSuccess
          ? 'unknown'
          : query.data === null
            ? 'viewer'
            : 'operator',
        running: status === 'running' || status === 'starting',
        finishedWell: status === 'exited' && terminal?.exitCode === 0,
        readError: query.isError,
      }}
      onRetryRead={() => void query.refetch()}
      retryPending={query.isFetching}
    />
  );
}

function NativeCard({
  engine,
  state,
  recipe,
  statusLoaded,
  hostName,
  installCheck,
  onInstall,
  onRetryRead,
  retryPending,
}: {
  engine: NativeEngine;
  state: InstallState;
  recipe: ACPEngineInstallRecipe | undefined;
  statusLoaded: boolean;
  hostName: string;
  installCheck: InstallCheckState;
  onInstall: (engine: NativeInstallEngine) => void;
} & Partial<ReadRetry>) {
  const locale = useLocale();
  const text = useUiMessages();
  const devicePresentation = useDevicePresentation();
  const viewer = state.access === 'viewer';
  const headingId = `engine-choice-${engine.id}`;
  const noInstallId = `engine-choice-${engine.id}-no-install`;
  // The recipe is the host's own answer to "can Station install this here":
  // absent when its look for the program did not finish, the engine is turned
  // off, or the managed policy does not allow it. A running installer is
  // always reachable, whatever the status says meanwhile.
  const offered = Boolean(recipe) || state.running;
  const unavailable = statusLoaded && !offered;
  // What the look after a good install found counts only while that install is
  // the last one: a newer attempt, running or failed, is what the card is about.
  const check =
    state.finishedWell && !state.running
      ? installCheck.checks[engine.id]
      : undefined;
  return (
    <li
      className="engine-choice__card"
      data-engine={engine.id}
      aria-labelledby={headingId}
    >
      <div className="engine-choice__head">
        <span className="engine-choice__icon" aria-hidden="true">
          <AgentIcon
            agent={{ name: engine.name, slug: engine.id }}
            size={24}
            markAfterHomePaint
          />
        </span>
        <h2 id={headingId} className="engine-choice__name">
          {engine.name}
        </h2>
      </div>
      <p className="engine-choice__blurb">{text(engine.blurb)}</p>
      {!viewer && recipe && (
        <p className="engine-choice__line">
          <DownloadGlyph aria-hidden="true" />
          <span>{text(engine.operatorLine)}</span>
        </p>
      )}
      {viewer && recipe ? (
        <EngineInstallHint
          name={engine.name}
          recipe={recipe}
          devicePresentation={devicePresentation}
        />
      ) : viewer ? (
        <p className="engine-choice__line">
          {text`Station can’t offer this install on ${hostName} right now.`}
        </p>
      ) : check === 'looking' ? (
        <LookingForEngine
          engineName={engine.name}
          hostName={hostName}
          className="engine-choice__line"
        />
      ) : check === 'not-found' ? (
        <InstalledButNotFound
          engineName={engine.name}
          hostName={hostName}
          docsUrl={recipe?.docsUrl}
          onCheckAgain={() => installCheck.look(engine.id)}
        />
      ) : check === 'settings-unreadable' ? (
        // The host could not read its own settings: nothing says the program
        // is missing, and looking again will not mend it until a stuck read
        // settles (a restart clears them all).
        <div className="engine-choice__action">
          <p id={noInstallId} className="engine-choice__line" role="status">
            {SETTINGS_UNREADABLE_LINE}
          </p>
          <Button
            {...locale.textProps}
            variant="secondary"
            onClick={() => installCheck.look(engine.id)}
          >
            {locale.ui('Try again')}
          </Button>
        </div>
      ) : state.readError || check === 'could-not-check' ? (
        // Whose install this is stays unknown (or the look for the program
        // could not be made), so Install is never offered and nothing says the
        // program is missing: the card says so and asks again.
        <div className="engine-choice__action">
          <p id={noInstallId} className="engine-choice__line" role="status">
            {text`Station couldn’t check this install on ${hostName}.`}
          </p>
          <Button
            {...locale.textProps}
            variant="secondary"
            pending={state.readError ? retryPending : false}
            onClick={
              state.readError ? onRetryRead : () => installCheck.look(engine.id)
            }
          >
            {locale.ui('Try again')}
          </Button>
        </div>
      ) : (
        <div className="engine-choice__action">
          <Button
            variant={engine.id === 'claude' ? 'primary' : 'secondary'}
            disabled={!offered || state.access === 'unknown'}
            aria-describedby={unavailable ? noInstallId : undefined}
            onClick={() => onInstall({ id: engine.id, name: engine.name })}
          >
            {state.running
              ? `Installing ${engine.name}…`
              : `Install ${engine.name}`}
          </Button>
          {unavailable ? (
            <p id={noInstallId} className="engine-choice__line">
              {text`Station can’t offer this install on ${hostName} right now.`}
            </p>
          ) : null}
        </div>
      )}
    </li>
  );
}

/**
 * First run with nothing installed (`first-run-05`): the one real decision, as
 * three cards and nothing picked. Claude Code and Codex are installed by
 * Station on the computer it runs on; Station's own engine needs no install,
 * only a provider.
 */
export function EngineChoice({
  hostName,
  installCheck,
  onInstall,
  onConnectProvider,
}: {
  hostName: string;
  installCheck: InstallCheckState;
  onInstall: (engine: NativeInstallEngine) => void;
  onConnectProvider: () => void;
}) {
  const locale = useLocale();
  const text = useUiMessages();
  const scope = useHostRequestAuthorityScope();
  const status = useSystemStatus();
  // Localize Station's fallback only. Never look up an operator's host name.
  const presentation = useDevicePresentation();
  const fallback =
    !presentation?.hostName &&
    (hostName === 'this computer' ||
      hostName === 'the computer Station runs on');
  const host = fallback ? text(hostName) : hostName;
  const [beforeHost, afterHost] = text(
    'Station uses coding engines, but none are on {0} yet.',
  ).split('{0}');
  return (
    <section
      {...locale.textProps}
      className="engine-choice"
      aria-labelledby="engine-choice-heading"
      data-testid="home-engine-choice"
    >
      <h1
        {...locale.textProps}
        id="engine-choice-heading"
        className="engine-choice__heading"
      >
        {locale.ui('Pick what will do the work')}
      </h1>
      <p className="engine-choice__lede">
        {beforeHost}
        <bdi className={fallback ? undefined : 'engine-choice__host'}>
          {host}
        </bdi>
        {afterHost}
      </p>
      <ul className="engine-choice__cards">
        {NATIVE_ENGINES.map((engine) => {
          const props = {
            engine,
            recipe: status.data?.externalEngines?.find(
              (row) => row.engineId === engine.id,
            )?.install,
            statusLoaded: status.isSuccess,
            hostName: host,
            installCheck,
            onInstall,
          };
          return scope ? (
            <ScopedNativeCard key={engine.id} scope={scope} {...props} />
          ) : (
            <NativeCard
              key={engine.id}
              state={{
                access: 'unknown',
                running: false,
                finishedWell: false,
                readError: false,
              }}
              {...props}
            />
          );
        })}
        <li
          className="engine-choice__card"
          data-engine="station"
          aria-labelledby="engine-choice-station"
        >
          <div className="engine-choice__head">
            <span className="engine-choice__icon" aria-hidden="true">
              <AgentIcon
                agent={{ name: 'Station', slug: 'station' }}
                size={24}
                markAfterHomePaint
              />
            </span>
            <h2
              {...locale.textProps}
              id="engine-choice-station"
              className="engine-choice__name"
            >
              {locale.ui('Station’s own engine')}
            </h2>
          </div>
          <p {...locale.textProps} className="engine-choice__blurb">
            {locale.ui(
              'Nothing to install. Connect a provider like OpenRouter or use a local model in Ollama.',
            )}
          </p>
          <p className="engine-choice__line">
            <LockGlyph aria-hidden="true" />
            <span {...locale.textProps}>
              {locale.ui('If a key is needed, enter it in a secure field')}
            </span>
          </p>
          <div className="engine-choice__action">
            <Button
              {...locale.textProps}
              variant="secondary"
              onClick={onConnectProvider}
            >
              {locale.ui('Connect a provider')}
            </Button>
          </div>
        </li>
      </ul>
    </section>
  );
}
