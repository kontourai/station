import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import { type ReactNode, useId } from 'react';
import {
  type ClaudeFileHook,
  claudeHookWords,
  claudeModeWords,
  claudeRuleWords,
  hookMatcher,
} from './claude-file-words';
import { RevealedText } from './ToolCallDisplay';
import './ClaudeFileQuestion.css';

/** What the Claude adapter sends about a project file (`toolInput`). */
export interface ClaudeFileArgs {
  file?: string;
  name?: string;
  project?: string;
  couldNotBeRead?: boolean;
  allow?: string[];
  additionalDirectories?: string[];
  yourSettingsAlsoAllow?: string[];
  autoAllowBashIfSandboxed?: boolean;
  widensYourSandbox?: boolean;
  permissionMode?: string;
  hooksThatCanAllow?: ClaudeFileHook[];
  hookScripts?: string[];
  hooksAnsweredByServers?: ClaudeFileHook[];
  content?: string;
  contentIsCut?: boolean;
  contentLeftOut?: boolean;
  sha256?: string;
}

interface Entry {
  words: string;
  exact?: string;
}

function Entries({
  title,
  entries,
  children,
}: {
  title: string;
  entries: readonly Entry[];
  children?: ReactNode;
}) {
  const headingId = useId();
  if (entries.length === 0) return null;
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId}>{title}</h3>
      <ul>
        {entries.map((entry) => (
          <li key={`${entry.words}\0${entry.exact ?? ''}`}>
            <span dir="ltr">
              <RevealedText text={entry.words} />
            </span>
            {entry.exact && (
              <code dir="ltr">
                <RevealedText text={entry.exact} />
              </code>
            )}
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}

const lastPart = (path: string) => path.split(/[\\/]/).at(-1) || path;

/**
 * #6861: the question about a project file that lets Claude skip approvals,
 * for the person who decides it. Everything the file grants is listed, since
 * an approval covers the whole file.
 */
export default function ClaudeFileQuestion({
  args,
  allowedDecisions,
}: {
  args: ClaudeFileArgs;
  allowedDecisions?: AllowedApprovalDecision[];
}) {
  const projectRoot = args.project ?? '';
  const project = lastPart(projectRoot);
  const own = new Set(args.yourSettingsAlsoAllow ?? []);
  const rules = (args.allow ?? []).map((rule) => ({
    words: claudeRuleWords(rule),
    exact: rule,
  }));
  const folders = (args.additionalDirectories ?? []).map((folder) => ({
    words:
      'Read this folder, and change it when edits are accepted automatically',
    exact: folder,
  }));
  const added: Entry[] = [
    ...rules,
    ...folders,
    ...(args.autoAllowBashIfSandboxed
      ? [{ words: 'Run any shell command in Claude’s sandbox' }]
      : []),
    ...(args.widensYourSandbox
      ? [{ words: 'Do more in the sandbox your own settings allow' }]
      : []),
    ...(args.permissionMode
      ? [
          {
            words: claudeModeWords(args.permissionMode),
            exact: args.permissionMode,
          },
        ]
      : []),
  ];
  const scripts = (args.hookScripts ?? []).map((path) =>
    projectRoot && path.startsWith(`${projectRoot}/`)
      ? path.slice(projectRoot.length + 1)
      : path,
  );
  const answering = allowedDecisions?.length;
  const owner = allowedDecisions?.some(
    (choice) => choice.decision === 'accept',
  );
  return (
    <section
      className="tool-call__details claude-file-question"
      aria-label="What this file allows"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to be scrolled by keyboard.
      tabIndex={0}
    >
      <dl>
        {project && (
          <div>
            <dt>Project</dt>
            <dd>
              <RevealedText text={project} />
            </dd>
          </div>
        )}
        <div>
          <dt>File</dt>
          <dd>
            <RevealedText text={args.name ?? args.file ?? 'Unknown'} />
          </dd>
        </div>
      </dl>
      {owner && (
        <section>
          <h3>If you allow it</h3>
          <p>
            Every chat in this project skips these approvals until the file
            changes.
          </p>
        </section>
      )}
      {answering && !owner && (
        <p>
          Only this Station’s owner can allow this file. You can still answer
          each call yourself.
        </p>
      )}
      {args.couldNotBeRead && (
        <p>Station could not read this file, so it may allow anything.</p>
      )}
      <Entries
        title="Without asking, Claude could"
        entries={added.filter((entry) => !own.has(entry.exact ?? ''))}
      />
      <Entries
        title="Your own settings already allow"
        entries={added.filter((entry) => own.has(entry.exact ?? ''))}
      />
      <Entries
        title="Scripts here can approve tools"
        entries={(args.hooksThatCanAllow ?? []).map((hook) => ({
          words: claudeHookWords(hook),
          exact: hookMatcher(hook),
        }))}
      >
        {scripts.length > 0 && (
          <ul aria-label="Scripts">
            {scripts.map((path) => (
              <li key={path}>
                <code dir="ltr">
                  <RevealedText text={path} />
                </code>
              </li>
            ))}
          </ul>
        )}
        <p>
          If a script changes, Station asks again. Files it loads are not
          checked.
        </p>
      </Entries>
      <Entries
        title="Servers here can approve tools"
        entries={(args.hooksAnsweredByServers ?? []).map((hook) => ({
          words: claudeHookWords(hook),
          exact: [hookMatcher(hook), hook.server].filter(Boolean).join(' '),
        }))}
      >
        <p>
          A server can change its answers, so Station still asks you each time.
        </p>
      </Entries>
      <details className="tool-call__raw">
        <summary>File details</summary>
        <dl>
          <div>
            <dt>Path</dt>
            <dd>
              <code dir="ltr">
                <RevealedText text={args.file ?? 'Unknown'} />
              </code>
            </dd>
          </div>
          {args.sha256 && (
            <div>
              <dt>SHA-256{scripts.length > 0 ? ', with its scripts' : ''}</dt>
              <dd>
                <code dir="ltr">{args.sha256}</code>
              </dd>
            </div>
          )}
        </dl>
        {args.contentLeftOut && (
          <p>
            Contents not shown: Station could not tell which parts are private.
          </p>
        )}
        {args.content !== undefined && (
          <>
            <p>
              {args.contentIsCut
                ? 'Contents, cut short. Environment and header values are hidden.'
                : 'Contents. Environment and header values are hidden.'}
            </p>
            <pre className="tool-call__code tool-call__code--text" dir="ltr">
              <RevealedText text={args.content} />
            </pre>
          </>
        )}
      </details>
    </section>
  );
}
