import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { Input } from '@kontourai/ui/react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { copyToClipboard } from '../../lib/clipboard';

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState('');
  return (
    <div className="station-mcp__copy">
      <pre>{text}</pre>
      <Button
        className="station-mcp__copy-button"
        onClick={async () =>
          setStatus(
            (await copyToClipboard(text))
              ? 'Copied'
              : 'Select the text to copy it',
          )
        }
      >
        Copy {label}
      </Button>
      <span role="status">{status}</span>
    </div>
  );
}

function Setup({ origin }: { origin: string }) {
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState(
    `mcp-${new URL(origin).port || 'local'}`,
  );
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(profile);
  const [showJson, setShowJson] = useState(false);
  const [control, setControl] = useState(false);
  const group = useId();
  const args = [
    'mcp-clients',
    'serve',
    `--station=${profile}`,
    control ? '--access=control' : '--access=read-only',
  ];
  const config = JSON.stringify(
    { mcpServers: { station: { command: 'station', args } } },
    null,
    2,
  );
  return (
    <section className="station-access-editor">
      <DisclosureToggle
        className="station-mcp__toggle"
        expanded={open}
        onToggle={() => setOpen(!open)}
      >
        Use Station in another app (MCP)
      </DisclosureToggle>
      {open && (
        <>
          <div className="station-nearby">
            <label htmlFor={group}>Connection name</label>
            <Input
              id={group}
              maxLength={64}
              value={profile}
              aria-invalid={!valid}
              aria-describedby={`${group}-help`}
              onChange={(event) => {
                setProfile(event.target.value);
                setControl(false);
              }}
            />
            <span
              id={`${group}-help`}
              className="station-access-option__detail"
            >
              {valid
                ? 'Use a new name for each app so you can remove its access separately.'
                : 'Start with a letter or number. Use only letters, numbers, dots, dashes and underscores.'}
            </span>
          </div>
          {valid && (
            <div className="station-access-editor" key={profile}>
              <fieldset
                className="station-access-editor__options"
                aria-label="Chat access"
              >
                {([false, true] as const).map((write) => (
                  <label key={String(write)} className="station-access-option">
                    <input
                      type="radio"
                      name={`${group}-access`}
                      checked={control === write}
                      onChange={() => setControl(write)}
                    />
                    <span>
                      <strong>{write ? 'Control' : 'Read only'}</strong>
                      <span className="station-access-option__detail">
                        {write
                          ? 'Also start, reply, steer and stop turns. Work can spend provider credits.'
                          : 'Find and read chats across Projects, including messages and Agent activity.'}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="station-nearby">
                <strong>1. Pair the app</strong>
                <span>
                  Run this with the Station CLI on this computer, then approve
                  the matching number here.
                </span>
                <CopyBlock
                  label="pairing command"
                  text={`station stations add ${profile} "${origin}" --pair --read-only --device-name=${profile}`}
                />
                {control && (
                  <span>
                    After pairing, set access for <code>{profile}</code> to{' '}
                    <strong>Delegation</strong>.
                  </span>
                )}
              </div>

              <div className="station-nearby">
                <strong>2. Add a local MCP server</strong>
                <span>
                  In the app, choose stdio and set the command to{' '}
                  <code>station</code>.
                </span>
                <CopyBlock
                  key={args.join(' ')}
                  label="arguments"
                  text={args.join('\n')}
                />
                <DisclosureToggle
                  className="station-mcp__toggle"
                  expanded={showJson}
                  onToggle={() => setShowJson(!showJson)}
                >
                  JSON configuration
                </DisclosureToggle>
                {showJson && (
                  <CopyBlock key={config} label="JSON" text={config} />
                )}
              </div>
              <div className="station-nearby">
                <strong>3. Check access</strong>
                <span>
                  Ask the app to list recent Station chats in a new
                  conversation.
                </span>
              </div>
              <span className="station-devices__footnote">
                Remove <code>{profile}</code> here to disconnect the app.
              </span>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function ConversationMcpSetup() {
  const { apiBase } = useApiBase();
  const scope = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery(
    apiBase,
    { enabled: !!scope },
    scope,
  );
  if (
    !scope ||
    scope.apiBase !== apiBase ||
    previews.isError ||
    !previews.data?.some((p) => p.id === 'conversation-mcp' && p.enabled)
  )
    return null;
  let url: URL;
  try {
    url = new URL(apiBase);
  } catch {
    return null;
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  return <Setup key={scope.authorityKey} origin={url.origin} />;
}
