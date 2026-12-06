import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { managedRuntimeInstallIdOf } from '@kontourai/station-contracts/managed-engine-install';
import { useDeleteACPConnectionMutation } from '@kontourai/station-sdk';
import { useMemo, useState } from 'react';
import { ActionRow } from '../components/ActionRow';
import { ACPConnectionSetupPanel } from '../components/acp-connections/ACPConnectionSetupPanel';
import { ConnectionIcon } from '../components/acp-connections/ConnectionIcon';
import { useACPConnectionSetupOwner } from '../components/acp-connections/useACPConnectionSetupOwner';
import { useStartChatWithEngine } from '../components/acp-connections/useStartChatWithEngine';
import {
  ACP_SLOW_DETAIL,
  ACP_SLOW_LABEL,
} from '../components/acp-connections/utils';
import { Button } from '../components/Button';
import { EngineInstallTerminal } from '../components/engine-install/EngineInstallTerminal';
import { EngineSignInDisclosure } from '../components/engine-sign-in/EngineSignInDisclosure';
import { EngineSignInPanel } from '../components/engine-sign-in/EngineSignInPanel';
import { WarningGlyph } from '../components/icons/Glyph';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { PageCallout } from '../components/PageCallout';
import { PageSection } from '../components/PageSection';
import { PageFrameActions } from '../components/page-frame';
import { StatusChip } from '../components/StatusChip';
import { TroubleshootAction } from '../components/troubleshoot/TroubleshootAction';
import {
  describeEngineProbeFailure,
  describeStationFailure,
} from '../utils/stationFailure';
import { useCustomizeDetailHeader } from './CustomizeSectionFrame';
import { CustomizeDetailTitle } from './customize/CustomizeDetailTitle';
import type { NotConnectedEngine } from './EngineAddFlow';
import './page-layout.css';

/**
 * Names the page in the Customize frame's header: the engine's mark, name and
 * state as the one title. Rendered only while the page itself is on screen, so
 * a check or edit running in place keeps the header its own step publishes.
 */
function NotConnectedHeader({
  connection,
  slow,
}: {
  connection: NotConnectedEngine['connection'];
  slow: boolean;
}) {
  const { id, name, icon } = connection;
  // A saved registry engine shows the mark it showed while it was being added.
  const markId = parseEngineId(connection.registryId ?? id);
  const detail = useMemo(
    () => ({
      title: (
        <CustomizeDetailTitle
          icon={
            <ConnectionIcon
              icon={icon}
              name={name}
              id={id}
              engineId={markId}
              size={24}
            />
          }
          name={name}
          status={
            <StatusChip tone={slow ? 'caution' : 'negative'}>
              {slow ? ACP_SLOW_LABEL : 'Not connected'}
            </StatusChip>
          }
        />
      ),
    }),
    [id, name, icon, markId, slow],
  );
  useCustomizeDetailHeader(detail);
  return null;
}

/**
 * A saved engine that never connected (a failed first add), on the Engines
 * page. It is not an engine Station has yet, so its only actions are the
 * repairs: check it again, edit a custom one's setup, or remove it. A check
 * or an edit runs in place and ends on the same result the add flow shows.
 */
export function NotConnectedEngineDetail({
  engine,
  repairing,
  onRepairingChange,
  onRemoved,
}: {
  engine: NotConnectedEngine;
  /** A check or edit is open; the owner keeps this page while it runs. */
  repairing: 'recheck' | 'edit' | null;
  onRepairingChange: (mode: 'recheck' | 'edit' | null) => void;
  onRemoved: () => void;
}) {
  const { connection, custom } = engine;
  const managed = Boolean(managedRuntimeInstallIdOf(connection.command));
  const slow = connection.status === 'slow';
  const owner = useACPConnectionSetupOwner();
  const startChat = useStartChatWithEngine();
  const remove = useDeleteACPConnectionMutation();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  if (repairing) {
    return (
      <>
        <ACPConnectionSetupPanel
          key={repairing}
          {...owner}
          editConnection={connection}
          recheck={repairing === 'recheck'}
          editable={custom}
          onDone={() => onRepairingChange(null)}
          onStartChat={(result) => void startChat.start(result.id, result.name)}
          startChatPending={startChat.pending}
        />
        {startChat.notice ? (
          <p className="editor-help engine-setup__notice" role="status">
            {startChat.notice}
          </p>
        ) : null}
      </>
    );
  }

  return (
    <>
      <NotConnectedHeader connection={connection} slow={slow} />
      <PageFrameActions>
        <ActionRow
          primary={
            <Button onClick={() => onRepairingChange('recheck')}>
              Retry check
            </Button>
          }
          secondary={
            custom ? (
              <Button onClick={() => onRepairingChange('edit')}>
                Edit setup
              </Button>
            ) : undefined
          }
          overflow={[
            {
              key: 'remove',
              label: 'Remove engine',
              tone: 'danger',
              onSelect: () => setConfirmRemove(true),
            },
          ]}
          overflowLabel={`Manage ${connection.name}`}
        />
      </PageFrameActions>
      <div className="page-columns">
        <div className="page-columns__main">
          {/* The verdict is the page's filled callout, as on a connected
              engine that is failing. Retry check is in the header. */}
          {!managed && (
            <PageCallout
              calloutId="engine-not-connected"
              tone={slow ? 'warning' : 'error'}
              filled
              icon={<WarningGlyph />}
              titleAs="h2"
              title={slow ? ACP_SLOW_LABEL : 'Not connected'}
              ariaLabel={`${connection.name} is not connected`}
              action={
                <TroubleshootAction
                  size="sm"
                  request={{
                    code: `engine-${connection.lastError?.phase ?? 'not-connected'}`,
                    message: `${connection.name}: ${connection.lastError?.message ?? 'not connected yet'}`,
                  }}
                />
              }
            >
              <div>
                {slow
                  ? ACP_SLOW_DETAIL
                  : "Station saved this engine but couldn't connect. Its agent appears once it connects."}
              </div>
              {connection.lastError ? (
                <div>
                  {describeEngineProbeFailure(
                    connection.lastError,
                    connection.name,
                  )}
                </div>
              ) : null}
            </PageCallout>
          )}
          {removeError ? (
            <p className="editor-error" role="alert">
              {removeError}
            </p>
          ) : null}
          {!managed && connection.installerId ? (
            <PageSection title="Install" headingAs="h2">
              <EngineInstallTerminal
                id={connection.installerId}
                installNeeded={connection.installerDetected !== true}
                onFinished={() => onRepairingChange('recheck')}
              />
            </PageSection>
          ) : null}
          {managed ? (
            <EngineSignInPanel
              connectionId={connection.id}
              onSignedIn={() => onRepairingChange('recheck')}
            />
          ) : (
            <PageSection title="Sign-in" headingAs="h2">
              <EngineSignInDisclosure
                connectionId={connection.id}
                engineName={connection.name}
                onSignedIn={() => onRepairingChange('recheck')}
              />
            </PageSection>
          )}
        </div>
      </div>
      <ConfirmModal
        isOpen={confirmRemove}
        title="Remove engine"
        message={`Remove "${connection.name}"? This deletes its saved setup.`}
        confirmLabel="Remove"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => {
          setConfirmRemove(false);
          setRemoveError(null);
          remove
            .mutateAsync(connection.id)
            .then(onRemoved, (error: unknown) =>
              setRemoveError(describeStationFailure(error).body),
            );
        }}
        onCancel={() => setConfirmRemove(false)}
      />
    </>
  );
}
