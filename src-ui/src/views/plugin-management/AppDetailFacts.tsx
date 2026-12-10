import {
  parseRegistryAppFacts,
  type RegistryAppFacts,
  type RegistryAppPlacement,
} from '@kontourai/station-contracts/catalog';
import { Tag } from '../../components/Tag';
import { bringsLine } from '../apps/discoverModel';
import type { ReadyPlugin } from './types';
import './AppDetailFacts.css';

type AppFacts = Extract<RegistryAppFacts, { kind: 'app' }>;

/** Where an app can open, in the words the apps design uses. */
const OPENS_IN: ReadonlyArray<readonly [RegistryAppPlacement, string]> = [
  ['screen', 'Your sidebar'],
  ['project-view', 'A project, as a view'],
  ['pane', 'Beside chat'],
];

/**
 * What a manifest capability lets the app use, in plain words. Only what
 * the app declares is listed: hooks that need no declaration, such as the
 * current project or toasts, cannot be seen from outside its code.
 */
const USES: Readonly<Record<string, string>> = {
  chat: 'Send to chat',
  agents: 'Run agents',
  navigation: 'Open the chat beside it',
  knowledge: 'Search knowledge',
};

/** The installed app's facts, or null when the server did not send them. */
export function installedAppFacts(plugin: ReadyPlugin): AppFacts | null {
  const facts = parseRegistryAppFacts(plugin.app);
  return facts?.kind === 'app' ? facts : null;
}

/**
 * What an installed app is (#5462, `apps-04`): what it puts in the sidebar,
 * what it brings, what it uses from Station, where its screen runs and where
 * it can open. Every fact is the server's derivation from the manifest and
 * layouts, the same one Apps › Discover shows.
 */
export function AppDetailFacts({
  facts,
  capabilities,
}: {
  facts: AppFacts;
  capabilities: readonly string[];
}) {
  const sidebar = facts.opensAs.includes('screen');
  const brings = bringsLine(facts);
  const uses = [
    ...new Set(
      capabilities.map((capability) => USES[capability] ?? capability),
    ),
  ];
  return (
    <div className="detail-panel__section app-facts">
      <section aria-labelledby="app-facts-sidebar">
        <h3 id="app-facts-sidebar" className="plugins__settings-header">
          What it puts in your sidebar
        </h3>
        {sidebar ? (
          <>
            <p className="app-facts__line">One row under Apps</p>
            {facts.screens.length > 0 && (
              <ul className="app-facts__tags" aria-label="Its tabs">
                {facts.screens.map((screen) => (
                  <li key={screen}>
                    <Tag>{screen}</Tag>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p className="app-facts__line">Nothing: it opens inside a project.</p>
        )}
      </section>
      <section aria-labelledby="app-facts-brings">
        <h3 id="app-facts-brings" className="plugins__settings-header">
          What it brings
        </h3>
        <p className="app-facts__line">{brings ?? 'Only its screen'}</p>
        {facts.knowledge.length > 0 && (
          <p className="app-facts__line">
            Knowledge: {facts.knowledge.join(', ')}
          </p>
        )}
        {facts.toolServers.length > 0 && (
          <p className="app-facts__line">
            Needs tool servers: {facts.toolServers.join(', ')}
          </p>
        )}
      </section>
      <section aria-labelledby="app-facts-uses">
        <h3 id="app-facts-uses" className="plugins__settings-header">
          What it uses from Station
        </h3>
        {uses.length > 0 ? (
          <ul className="app-facts__tags">
            {uses.map((use) => (
              <li key={use}>
                <Tag>{use}</Tag>
              </li>
            ))}
          </ul>
        ) : (
          <p className="app-facts__line">It declares nothing.</p>
        )}
        {facts.inProcessScreen ? (
          <p className="app-facts__line app-facts__runs">
            Its screen runs inside Station&rsquo;s window, as you.
          </p>
        ) : facts.sandboxedToolView ? (
          <p className="app-facts__line app-facts__runs">
            Its screen runs in a sandboxed frame.
          </p>
        ) : null}
      </section>
      <section aria-labelledby="app-facts-opens">
        <h3 id="app-facts-opens" className="plugins__settings-header">
          Where it can open
        </h3>
        <ul className="app-facts__tags">
          {OPENS_IN.filter(([placement]) =>
            facts.opensAs.includes(placement),
          ).map(([placement, label]) => (
            <li key={placement}>
              <Tag>{label}</Tag>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
