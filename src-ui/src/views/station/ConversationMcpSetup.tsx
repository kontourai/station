import { MatchNumber } from '@kontourai/station-connect';
import { Input } from '@kontourai/ui/react';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { SkeletonList } from '../../components/state';
import { copyToClipboard } from '../../lib/clipboard';
import {
  desktopMcp,
  type McpLaunch,
} from '../../platform/native/conversationMcp';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';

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

const validName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function connectionName(origin: string) {
  const { hostname, port } = new URL(origin);
  const host =
    hostname === '127.0.0.1' ? '' : hostname.replace(/[^a-z0-9-]/gi, '-');
  return ['mcp', host.slice(0, 50), port || (host ? '' : 'local')]
    .filter(Boolean)
    .join('-');
}

export default function ConversationMcpSetup({
  origin,
  open,
}: {
  origin: string;
  open: boolean;
}) {
  const { isDesktop } = usePlatformProfile();
  const [installed, setInstalled] = useState<McpLaunch | null | undefined>(
    isDesktop ? undefined : null,
  );
  useEffect(() => {
    if (!isDesktop) return;
    let current = true;
    void desktopMcp(origin)
      .catch(() => null)
      .then((launch) => {
        if (current) setInstalled(launch);
      });
    return () => {
      current = false;
    };
  }, [isDesktop, origin]);
  const [manual, setManual] = useState(false);
  const bundled = manual ? null : installed;
  const [pairing, setPairing] = useState<
    'waiting' | 'paired' | 'exists' | 'failed'
  >();
  const [number, setNumber] = useState('');
  const waiting = pairing === 'waiting';
  const [profile, setProfile] = useState(connectionName(origin));
  const valid = validName.test(profile);
  const [additional, setAdditional] = useState('');
  const others = additional.trim()
    ? additional.split(',').map((name) => name.trim())
    : [];
  const distinct = new Set(
    [profile, ...others].map((name) => name.toLowerCase()),
  );
  const canCombine =
    others.length <= 7 &&
    others.every((name) => validName.test(name)) &&
    distinct.size === others.length + 1;
  const [showJson, setShowJson] = useState(false);
  const [control, setControl] = useState(false);
  const group = useId();
  if (!open) return null;
  if (installed === undefined)
    return <SkeletonList count={1} label="Loading MCP setup" />;
  async function pair() {
    setPairing('waiting');
    setNumber('');
    try {
      const result = await desktopMcp(origin, { profile, onNumber: setNumber });
      setPairing(result ? 'paired' : 'failed');
    } catch (error) {
      setPairing(error === 'exists' ? 'exists' : 'failed');
    }
  }
  const command = bundled?.command ?? 'station';
  const args = [
    ...(bundled
      ? [bundled.script, 'serve', origin, bundled.root]
      : ['mcp-clients', 'serve']),
    `--station=${profile}`,
    control ? '--access=control' : '--access=read-only',
    ...others.map((name) => `--include=${name}:read-only`),
  ];
  const config = JSON.stringify(
    {
      mcpServers: {
        [`station_${profile.replaceAll('_', '__').replaceAll('.', '_d')}`]: {
          command,
          args,
        },
      },
    },
    null,
    2,
  );
  return (
    <>
      <div className="station-nearby">
        {installed && (
          <>
            <span>
              {bundled
                ? 'This computer uses the MCP server included with Station. Reconnect the app after Station updates.'
                : 'Install the Station CLI on the computer running the MCP app.'}
            </span>
            {bundled?.command.endsWith('.exe') && (
              <strong>
                Disconnect this MCP server before updating Station on Windows.
              </strong>
            )}
            <Button
              disabled={waiting}
              onClick={() => {
                setManual(!manual);
                setPairing(undefined);
                setControl(false);
                setAdditional('');
              }}
            >
              {manual ? 'Use bundled server' : 'Use Station CLI instead'}
            </Button>
          </>
        )}
        <label htmlFor={group}>Connection name</label>
        <Input
          id={group}
          maxLength={64}
          value={profile}
          disabled={waiting}
          aria-invalid={!valid}
          aria-describedby={`${group}-help`}
          onChange={(event) => {
            setProfile(event.target.value);
            setPairing(undefined);
            setControl(false);
          }}
        />
        <span id={`${group}-help`} className="station-access-option__detail">
          {valid
            ? 'Use a new name for each app and Station so you can revoke access separately.'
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
                      ? 'Also manage chats, delegate work and send messages. Work can spend provider credits.'
                      : 'Find chats and read their messages, activity and related chats.'}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="station-nearby">
            <strong>1. Pair the app</strong>
            {bundled ? (
              <>
                {pairing !== 'paired' && (
                  <Button disabled={waiting} onClick={pair}>
                    {waiting ? 'Waiting for approval…' : 'Pair this app'}
                  </Button>
                )}
                <div role="status">
                  {waiting && number && (
                    <MatchNumber
                      value={number}
                      note="Approve this number in Devices with access or Notifications."
                    />
                  )}
                  {pairing === 'paired' && 'Paired with read-only access.'}
                  {pairing === 'exists' &&
                    'This name is already saved. If access was revoked or lost, pair under a new name and replace the app’s configuration.'}
                  {pairing === 'failed' &&
                    'Pairing did not complete. Check the request in Devices with access and try again.'}
                  {!pairing &&
                    'Pair once with read-only access. If this app is already paired, use its connection name and skip to step 2.'}
                </div>
              </>
            ) : (
              <>
                <span>
                  Run this on the MCP app’s computer and approve the matching
                  number here.
                  {new URL(origin).protocol === 'http:' &&
                    ' For another computer, open Station at its HTTPS address first.'}
                </span>
                <CopyBlock
                  label="pairing command"
                  text={`station stations add ${profile} "${origin}" --pair --read-only --device-name=${profile}`}
                />
              </>
            )}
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
              Choose stdio and enter one argument per line, keeping spaces
              within paths.
            </span>
            <CopyBlock key={command} label="command" text={command} />
            <label htmlFor={`${group}-include`}>
              Other paired Stations (optional)
            </label>
            <Input
              id={`${group}-include`}
              value={additional}
              maxLength={460}
              aria-invalid={!canCombine}
              aria-describedby={`${group}-combine`}
              onChange={(event) => setAdditional(event.target.value)}
            />
            <span
              id={`${group}-combine`}
              className="station-access-option__detail"
            >
              {canCombine
                ? 'Separate paired connection names with commas. The app can read and search these Stations.'
                : 'Enter up to seven distinct connection names, excluding this one.'}
            </span>
            {canCombine && (
              <>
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
              </>
            )}
          </div>
          <div className="station-nearby">
            <strong>3. Check access</strong>
            <span>
              {others.length
                ? 'Ask the app to list Stations. Name the Station for each chat or action.'
                : 'Ask the app to list recent Station chats in a new conversation.'}
            </span>
          </div>
          <span className="station-devices__footnote">
            Remove <code>{profile}</code> here to disconnect the app.
          </span>
        </div>
      )}
    </>
  );
}
