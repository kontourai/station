import type { ACPEngineInstallRecipe } from '@kontourai/station-contracts/acp';
import { useEngineInstallTerminal } from '@kontourai/station-sdk/engine-setup';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useSystemStatus } from '../../hooks/useSystemStatus';
import { Button } from '../Button';
import { EngineInstallHint } from '../engine-install/EngineInstallHint';
import { AgentIcon } from '../icons/AgentIcon';
import { DownloadGlyph, LockGlyph } from '../icons/Glyph';
import './EngineChoice.css';
import './HomeSlotNarrow.css';

/** The two engines Station installs itself, through its own reviewed recipes. */
export interface NativeInstallEngine {
  id: 'claude' | 'codex';
  name: string;
}

const NATIVE_ENGINES = [
  {
    id: 'claude',
    name: 'Claude Code',
    blurb:
      'Anthropic’s coding engine. Sign in with a Claude subscription or use an API key.',
    operatorLine: 'Installs with one command in Station’s terminal',
    viewerLine: (host: string) => `Installs on ${host} with one command`,
  },
  {
    id: 'codex',
    name: 'Codex',
    blurb:
      'OpenAI’s coding engine. Sign in with a ChatGPT plan or use an API key.',
    operatorLine: 'Needs Node.js',
    viewerLine: (host: string) => `Needs Node.js on ${host}`,
  },
] as const;

type NativeEngine = (typeof NATIVE_ENGINES)[number];
type Scope = NonNullable<ReturnType<typeof useHostRequestAuthorityScope>>;

interface InstallState {
  /**
   * Whose install this is. The Station operator may run it; anyone else is
   * told what to run on the computer. The host answers a viewer who is not the
   * operator with no data, and that is the whole signal. Until it answers the
   * card reads as the operator's, so a person who may install never sees the
   * instruction flash by.
   */
  access: 'operator' | 'viewer';
  /** An installer is running on the host now: the button reopens its view. */
  running: boolean;
}

function ScopedNativeCard(props: {
  engine: NativeEngine;
  scope: Scope;
  recipe: ACPEngineInstallRecipe | undefined;
  statusLoaded: boolean;
  hostName: string;
  onInstall: (engine: NativeInstallEngine) => void;
}) {
  const { query } = useEngineInstallTerminal(props.engine.id, props.scope);
  const status = query.data?.terminal?.status;
  return (
    <NativeCard
      {...props}
      state={{
        access: query.isSuccess && query.data === null ? 'viewer' : 'operator',
        running: status === 'running' || status === 'starting',
      }}
    />
  );
}

function NativeCard({
  engine,
  state,
  recipe,
  statusLoaded,
  hostName,
  onInstall,
}: {
  engine: NativeEngine;
  state: InstallState;
  recipe: ACPEngineInstallRecipe | undefined;
  statusLoaded: boolean;
  hostName: string;
  onInstall: (engine: NativeInstallEngine) => void;
}) {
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
  return (
    <li
      className="engine-choice__card"
      data-engine={engine.id}
      aria-labelledby={headingId}
    >
      <div className="engine-choice__head">
        <span className="engine-choice__icon" aria-hidden="true">
          <AgentIcon agent={{ name: engine.name, slug: engine.id }} size={24} />
        </span>
        <h2 id={headingId} className="engine-choice__name">
          {engine.name}
        </h2>
      </div>
      <p className="engine-choice__blurb">{engine.blurb}</p>
      <p className="engine-choice__line">
        <DownloadGlyph aria-hidden="true" />
        <span>
          {viewer ? engine.viewerLine(hostName) : engine.operatorLine}
        </span>
      </p>
      {viewer && recipe ? (
        <EngineInstallHint
          name={engine.name}
          recipe={recipe}
          devicePresentation={devicePresentation}
        />
      ) : viewer ? (
        <p className="engine-choice__line">
          Station can’t offer this install on {hostName} right now.
        </p>
      ) : (
        <div className="engine-choice__action">
          <Button
            variant={engine.id === 'claude' ? 'primary' : 'secondary'}
            disabled={!offered}
            aria-describedby={unavailable ? noInstallId : undefined}
            onClick={() => onInstall({ id: engine.id, name: engine.name })}
          >
            {state.running
              ? `Installing ${engine.name}…`
              : `Install ${engine.name}`}
          </Button>
          {unavailable ? (
            <p id={noInstallId} className="engine-choice__line">
              Station can’t offer this install on {hostName} right now.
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
  onInstall,
  onConnectProvider,
}: {
  hostName: string;
  onInstall: (engine: NativeInstallEngine) => void;
  onConnectProvider: () => void;
}) {
  const scope = useHostRequestAuthorityScope();
  const status = useSystemStatus();
  return (
    <section
      className="engine-choice"
      aria-labelledby="engine-choice-heading"
      data-testid="home-engine-choice"
    >
      <h1 id="engine-choice-heading" className="engine-choice__heading">
        Pick what will do the work
      </h1>
      <p className="engine-choice__lede">
        Station runs coding engines for you. None are on{' '}
        <span className="engine-choice__host">{hostName}</span> yet, so choose
        one to start. You can add others later.
      </p>
      <ul className="engine-choice__cards">
        {NATIVE_ENGINES.map((engine) => {
          const props = {
            engine,
            recipe: status.data?.externalEngines?.find(
              (row) => row.engineId === engine.id,
            )?.install,
            statusLoaded: status.isSuccess,
            hostName,
            onInstall,
          };
          return scope ? (
            <ScopedNativeCard key={engine.id} scope={scope} {...props} />
          ) : (
            <NativeCard
              key={engine.id}
              state={{ access: 'operator', running: false }}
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
              />
            </span>
            <h2 id="engine-choice-station" className="engine-choice__name">
              Station’s own engine
            </h2>
          </div>
          <p className="engine-choice__blurb">
            Nothing to install. Connect a provider you already pay for, such as
            an API key or OpenRouter, or a local model in Ollama.
          </p>
          <p className="engine-choice__line">
            <LockGlyph aria-hidden="true" />
            <span>You’ll paste a key in a secure field</span>
          </p>
          <div className="engine-choice__action">
            <Button variant="secondary" onClick={onConnectProvider}>
              Connect a provider
            </Button>
          </div>
        </li>
      </ul>
    </section>
  );
}
