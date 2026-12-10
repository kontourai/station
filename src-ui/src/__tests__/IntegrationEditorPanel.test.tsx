/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { IntegrationEditorPanel } from '../views/integrations/IntegrationEditorPanel';

/** A stateful host for the variable editor: edits round-trip through `onUpdate`. */
function VariableEditorFixture({
  onSave,
}: {
  onSave: (form: unknown) => void;
}) {
  const [form, setForm] = useState<any>({
    id: 'demo-server',
    displayName: 'Demo Server',
    description: 'Test server',
    kind: 'mcp',
    transport: 'stdio',
    command: 'npx',
    args: [],
    env: { PLAIN: 'value' },
    secretEnv: { FIRST: 'one', SECOND: 'two' },
    connected: false,
  });
  return (
    <IntegrationEditorPanel
      editForm={form}
      isNew={false}
      locked={false}
      message={null}
      viewMode="form"
      rawJson=""
      rawError={null}
      savePending={false}
      reconnectPending={false}
      onReconnect={vi.fn()}
      onDelete={vi.fn()}
      onSave={() => onSave(form)}
      onSwitchToForm={vi.fn()}
      onSwitchToRaw={vi.fn()}
      onRawJsonChange={vi.fn()}
      onUpdate={setForm}
      onUnlock={vi.fn()}
    />
  );
}

describe('IntegrationEditorPanel', () => {
  test('edits trust policy and shows recorded person changes', () => {
    const save = vi.fn();
    function Fixture() {
      const [form, setForm] = useState<any>({
        id: 'mail',
        kind: 'mcp',
        contentTrust: 'untrusted',
        probe: {
          ok: true,
          toolCount: 1,
          checkedAt: '2026-01-01T00:00:00Z',
          tools: [{ name: 'send_reply' }],
        },
        untrustedContentChanges: [
          {
            at: '2026-01-01T00:00:00Z',
            by: 'person',
            contentTrust: 'untrusted',
          },
        ],
      });
      return (
        <IntegrationEditorPanel
          editForm={form}
          isNew={false}
          locked={false}
          message={null}
          viewMode="form"
          rawJson=""
          rawError={null}
          savePending={false}
          reconnectPending={false}
          trustControlsEnabled
          onReconnect={vi.fn()}
          onDelete={vi.fn()}
          onSave={() => save(form)}
          onSwitchToForm={vi.fn()}
          onSwitchToRaw={vi.fn()}
          onRawJsonChange={vi.fn()}
          onUpdate={setForm}
          onUnlock={vi.fn()}
        />
      );
    }
    render(<Fixture />);
    fireEvent.change(screen.getByLabelText('Content classification'), {
      target: { value: 'trusted' },
    });
    fireEvent.change(screen.getByLabelText('Default after untrusted content'), {
      target: { value: 'deny' },
    });
    fireEvent.change(
      screen.getByLabelText('send_reply after untrusted content'),
      { target: { value: 'allow' } },
    );
    fireEvent.click(screen.getByLabelText('Trust read-only hints'));
    expect(screen.getByText(/person/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        contentTrust: 'trusted',
        trustReadOnlyHints: true,
        untrustedContentPermissions: {
          default: 'deny',
          tools: { send_reply: 'allow' },
        },
      }),
    );
  });
  test('uses user-facing copy before a tool server has been checked', () => {
    render(
      <IntegrationEditorPanel
        editForm={{ id: 'demo-server', kind: 'mcp', enabled: true }}
        isNew={false}
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    expect(screen.getByText('Not checked yet')).toBeTruthy();
    expect(screen.queryByText(/never probed/i)).toBeNull();
  });

  test('renders persisted-but-not-live state as a warning and reflects persisted disabled state', () => {
    render(
      <IntegrationEditorPanel
        editForm={{ id: 'demo-server', kind: 'mcp', enabled: false }}
        isNew={false}
        locked={false}
        message={{
          type: 'warning',
          text: 'Saved. Not yet live — restart required.',
        }}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onToggleEnabled={vi.fn()}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    expect(
      screen.getByText('Saved. Not yet live — restart required.').className,
    ).toContain('plugins__message--warning');
    // Enable and Disable live in the header's overflow menu, not beside Save.
    expect(screen.queryByRole('button', { name: 'Enable' })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'More tool server actions' }),
    );
    expect(screen.getByRole('menuitem', { name: 'Enable' })).toBeTruthy();
    expect(screen.getByText('Disabled')).toBeTruthy();
  });
  test('shows failed health verbatim and stages tool changes behind Apply', () => {
    const onToggleTool = vi.fn();
    const onApplyTools = vi.fn();
    render(
      <IntegrationEditorPanel
        editForm={{
          id: 'demo-server',
          kind: 'mcp',
          enabled: true,
          displayName: 'Demo Server',
          transport: 'stdio',
          command: 'demo',
          probe: {
            ok: false,
            error: 'verbatim connection failure',
            toolCount: 0,
            checkedAt: '2026-08-14T18:00:00.000Z',
          },
          tools: [{ name: 'demo_write' }],
          disabledTools: [],
        }}
        isNew={false}
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        pendingDisabledTools={['demo_write']}
        onToggleTool={onToggleTool}
        onApplyTools={onApplyTools}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );
    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText('verbatim connection failure')).toBeTruthy();
    expect(screen.getByText('Disabled · pending')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /demo_write/i }));
    expect(onToggleTool).toHaveBeenCalledWith('demo_write');
    fireEvent.click(screen.getByRole('button', { name: 'Apply tool changes' }));
    expect(onApplyTools).toHaveBeenCalledTimes(1);
  });
  test('uses shared section rhythm for the form editor pane', () => {
    const { container } = render(
      <IntegrationEditorPanel
        editForm={{
          id: 'demo-server',
          displayName: 'Demo Server',
          description: 'Test server',
          kind: 'mcp',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', 'demo-server'],
          env: { API_KEY: 'secret' },
          connected: false,
        }}
        isNew={false}
        locked={false}
        message={{ type: 'success', text: 'Saved' }}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    expect(screen.getByText('Editor mode')).toBeTruthy();
    expect(screen.getByText('Basics')).toBeTruthy();
    expect(screen.getByText('Connection')).toBeTruthy();
    expect(screen.getByText('Environment Variables')).toBeTruthy();
    expect(container.querySelectorAll('.agent-editor__section')).toHaveLength(
      5,
    );
  });

  test('shows the raw editor section when switched to raw mode', () => {
    const onSwitchToRaw = vi.fn();

    render(
      <IntegrationEditorPanel
        editForm={{
          id: 'demo-server',
          displayName: 'Demo Server',
          description: 'Test server',
          kind: 'mcp',
          transport: 'stdio',
          command: 'npx',
          args: [],
          env: {},
          connected: true,
        }}
        isNew={false}
        locked={false}
        message={null}
        viewMode="raw"
        rawJson='{"mcpServers":{}}'
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={onSwitchToRaw}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    expect(screen.getByText('Raw configuration')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      '{"mcpServers":{}}',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Raw JSON' }));
    expect(onSwitchToRaw).toHaveBeenCalled();
  });
  test('shows configured secret names without retaining material', () => {
    render(
      <IntegrationEditorPanel
        editForm={{
          id: 'secure',
          kind: 'mcp',
          transport: 'stdio',
          secretEnvKeys: ['API_TOKEN'],
        }}
        isNew={false}
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );
    const input = screen.getByLabelText(
      'API_TOKEN secret value',
    ) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('Set — enter to replace');
    expect(input.autocomplete).toBe('new-password');
  });

  test('uses tool-server terminology for new entries', () => {
    render(
      <IntegrationEditorPanel
        editForm={{
          id: '',
          displayName: '',
          description: '',
          kind: 'mcp',
          transport: 'stdio',
          command: '',
          args: [],
          env: {},
          connected: false,
        }}
        isNew
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    expect(screen.getByText('New tool server')).toBeTruthy();
    expect(
      screen.getByText('Disabled until you explicitly enable it'),
    ).toBeTruthy();
  });

  // Audit CI-R7: `station-docs`/`station-control` persist as `kind: 'mcp'`,
  // so the panel's `kind === 'builtin'` test was false for them and it
  // offered a Delete the runtime silently undid on its next start. The
  // built-in fact is now server-derived (`builtin`).
  test('a runtime-registered built-in is tagged and cannot be deleted', () => {
    render(
      <IntegrationEditorPanel
        editForm={{
          id: 'station-docs',
          kind: 'mcp',
          builtin: true,
          enabled: true,
          displayName: 'Station Docs',
        }}
        isNew={false}
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onToggleEnabled={vi.fn()}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    expect(screen.getByText('Built in')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'More tool server actions' }),
    );
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Disable' })).toBeTruthy();
    expect(
      screen.getByText(
        /Built into Station and re-created every time it starts/,
      ),
    ).toBeTruthy();
  });

  test('a user-added tool server keeps its Delete', () => {
    render(
      <IntegrationEditorPanel
        editForm={{ id: 'audit-echo', kind: 'mcp', enabled: true }}
        isNew={false}
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'More tool server actions' }),
    );
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
    expect(screen.queryByText('Built in')).toBeNull();
  });

  // CI-R15: the live catalogue is empty until a session opens a client, so a
  // server could report "1 tool" that no surface could ever name.
  test('names the tools the last probe saw when the live catalogue is empty', () => {
    render(
      <IntegrationEditorPanel
        editForm={{
          id: 'audit-echo',
          kind: 'mcp',
          enabled: true,
          tools: [],
          probe: {
            ok: true,
            toolCount: 2,
            toolNames: ['echo', 'reverse'],
            checkedAt: '2026-08-22T18:00:00.000Z',
          },
        }}
        isNew={false}
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );

    expect(screen.getByText('echo')).toBeTruthy();
    expect(screen.getByText('reverse')).toBeTruthy();
  });

  test('shows where each external engine sends calls (#3483)', () => {
    render(
      <IntegrationEditorPanel
        editForm={
          {
            id: 'tracker',
            kind: 'mcp',
            transport: 'stdio',
            command: 'node',
            engineCoverage: [
              { engine: 'claude', coverage: 'station-gated' },
              { engine: 'codex', coverage: 'engine-direct' },
              { engine: 'acp', coverage: 'not-delivered' },
            ],
          } as any
        }
        isNew={false}
        locked={false}
        message={null}
        viewMode="form"
        rawJson=""
        rawError={null}
        savePending={false}
        reconnectPending={false}
        trustControlsEnabled
        onReconnect={vi.fn()}
        onDelete={vi.fn()}
        onSave={vi.fn()}
        onSwitchToForm={vi.fn()}
        onSwitchToRaw={vi.fn()}
        onRawJsonChange={vi.fn()}
        onUpdate={vi.fn()}
        onUnlock={vi.fn()}
      />,
    );
    const list = screen.getByLabelText('Other engines');
    expect(list.textContent).toContain('Claude CodeStation applies these');
    expect(list.textContent).toContain('CodexDirect connection');
    expect(list.textContent).toContain('ACP agentsNot offered');
    expect(
      screen.getByText(
        /reaches this server itself, so Station can.t gate its calls/,
      ),
    ).toBeTruthy();
  });

  test('renaming a variable keeps its row in place and drops the old name', () => {
    const save = vi.fn();
    render(<VariableEditorFixture onSave={save} />);
    const nameInputs = () =>
      screen.getAllByPlaceholderText('KEY') as HTMLInputElement[];
    const names = () => nameInputs().map((input) => input.value);
    expect(names()).toEqual(['PLAIN', 'FIRST', 'SECOND']);

    // The row being typed in must stay where it is: rows are keyed by
    // position, so a rename that reordered them moved the caret to another
    // variable on the next keystroke.
    fireEvent.change(nameInputs()[1], { target: { value: 'FIRST_KEY' } });
    expect(names()).toEqual(['PLAIN', 'FIRST_KEY', 'SECOND']);

    // A variable from `env` is renamed there, not copied under a new name.
    fireEvent.change(nameInputs()[0], { target: { value: 'RENAMED' } });
    expect(names()).toEqual(['RENAMED', 'FIRST_KEY', 'SECOND']);
    expect(screen.getByRole('button', { name: 'Remove SECOND' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        env: { RENAMED: 'value' },
        secretEnv: { FIRST_KEY: 'one', SECOND: 'two' },
      }),
    );
  });
});
