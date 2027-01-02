// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ComposerChoice } from '../components/ComposerChoice';
import { ComposerRunControl } from '../components/ComposerRunControl';
import { AgentIcon } from '../components/icons/AgentIcon';

afterEach(cleanup);

test('one setup button names current choices, opens every picker, and tracks changes', () => {
  const choose = vi.fn();
  const view = (approval: string) => (
    <ComposerRunControl label="Writer · Sonnet" icon={<span>marks</span>}>
      {[
        'Agent: Writer',
        'Model: Sonnet',
        `Approval: ${approval}`,
        'Session mode: Plan',
      ].map((label) => (
        <ComposerChoice
          key={label.split(':')[0]}
          aria-label={label}
          caption={label.split(':')[0]}
          value={label.split(':')[1]}
          onClick={choose}
        />
      ))}
    </ComposerRunControl>
  );
  const result = render(view('Ask'));
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(trigger.getAttribute('aria-label')).toContain(
    'Writer · Sonnet; Ask; Plan',
  );
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Run settings' })).toBeTruthy();
  for (const name of [
    'Agent: Writer',
    'Model: Sonnet',
    'Approval: Ask',
    'Session mode: Plan',
  ])
    fireEvent.click(screen.getByRole('button', { name }));
  expect(choose).toHaveBeenCalledTimes(4);
  result.rerender(view('Set by engine'));
  fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(trigger.getAttribute('aria-label')).toContain('Set by engine');
  expect(trigger.getAttribute('aria-label')).not.toContain('; Ask');
});

test('omits absent controls and keeps the visible label first', () => {
  render(
    <ComposerRunControl label="Choose agent" icon={null}>
      <span />
    </ComposerRunControl>,
  );
  expect(
    screen.getByTestId('run-setup-trigger').getAttribute('aria-label'),
  ).toBe('Choose agent');
  expect(screen.getByTestId('run-setup-trigger').textContent?.trim()).toBe(
    'Choose agent',
  );
});
test('exposes exceptional safety state on the closed trigger', () => {
  const view = (safetyLabel?: string) => (
    <ComposerRunControl label="Writer" icon={null}>
      <ComposerChoice
        caption="Approval"
        value="Ask"
        aria-label="Approval: Ask"
        safetyLabel={safetyLabel}
      />
    </ComposerRunControl>
  );
  const result = render(view('Approval pending; Conversation override'));
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector('.composer-run-control__safety svg'),
  ).toBeTruthy();
  expect(trigger.getAttribute('aria-label')).toContain(
    'Approval pending; Conversation override',
  );
  result.rerender(view());
  expect(trigger.querySelector('.composer-run-control__safety')).toBeNull();
});

test('neutral conversation changes and approval risk remain separate on the closed trigger', () => {
  const view = (safetyLabel?: string) => (
    <ComposerRunControl label="Writer" icon={null}>
      <ComposerChoice
        caption="Approval"
        value="Ask"
        aria-label="Approval: Ask"
        changedForConversation
        safetyLabel={safetyLabel}
      />
    </ComposerRunControl>
  );
  const result = render(view());
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(trigger.querySelector('.composer-run-control__changed')).toBeTruthy();
  expect(trigger.querySelector('.composer-run-control__safety')).toBeNull();
  expect(trigger.getAttribute('aria-label')).toContain(
    'changed for this conversation',
  );
  result.rerender(view('Full access'));
  expect(
    trigger.querySelector('.composer-run-control__safety svg'),
  ).toBeTruthy();
  expect(trigger.getAttribute('aria-label')).toContain('Full access');
});

test('identical Agent and engine brands render one mark; different brands overlap', () => {
  const view = (engineId: 'claude' | 'codex') => (
    <ComposerRunControl
      label="Writer · Sonnet"
      icon={<AgentIcon agent={{ name: 'Writer', engineId: 'claude' }} />}
      engineId={engineId}
    >
      <span />
    </ComposerRunControl>
  );
  const result = render(view('claude'));
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(trigger.querySelectorAll('.brand-icon')).toHaveLength(1);
  result.rerender(view('codex'));
  expect(trigger.querySelectorAll('.brand-icon')).toHaveLength(2);
  expect(
    trigger.querySelector(
      '.composer-run-control__engine-mark [data-brand-key="codex"]',
    ),
  ).toBeTruthy();
});

test('missing and unbranded Agents render the generic glyph, never initials', () => {
  const view = (icon: React.ReactNode) => (
    <ComposerRunControl label="demo-agent" icon={icon}>
      <span />
    </ComposerRunControl>
  );
  const result = render(view(null));
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector('.composer-run-control__agent-mark svg'),
  ).toBeTruthy();
  result.rerender(
    view(<AgentIcon agent={{ name: 'demo-agent', id: 'demo' }} />),
  );
  expect(
    trigger.querySelector('.composer-run-control__agent-mark svg'),
  ).toBeTruthy();
  expect(trigger.querySelector('.brand-icon__initials')).toBeNull();
});

test('safety is a corner badge and the model has its own untruncated label segment', () => {
  render(
    <ComposerRunControl label="A long Agent name · Mini" icon={null}>
      <ComposerChoice
        caption="Approval"
        value="Full access"
        aria-label="Approval: Full access"
        safetyLabel="Full access"
      />
    </ComposerRunControl>,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector(
      '.composer-run-control__marks .composer-run-control__safety svg',
    ),
  ).toBeTruthy();
  expect(trigger.getAttribute('aria-label')).toContain('Full access');
  expect(
    trigger.querySelector('.composer-run-control__agent')?.textContent,
  ).toBe('A long Agent name · ');
  expect(
    trigger.querySelector('.composer-run-control__model')?.textContent,
  ).toBe('Mini');
});

test('a choice that opens its own dialog can close Agent & model behind it', () => {
  const openHandoff = vi.fn();
  const keep = vi.fn();
  render(
    <ComposerRunControl label="Writer" icon={null}>
      <ComposerChoice
        aria-label="Agent: Writer"
        caption="Agent"
        value="Writer"
        closesRunSetup
        onClick={openHandoff}
      />
      <ComposerChoice
        aria-label="Model: Sonnet"
        caption="Model"
        value="Sonnet"
        onClick={keep}
      />
    </ComposerRunControl>,
  );
  fireEvent.click(screen.getByTestId('run-setup-trigger'));
  fireEvent.click(screen.getByRole('button', { name: 'Model: Sonnet' }));
  // An ordinary choice leaves the panel open.
  expect(screen.getByRole('dialog', { name: 'Run settings' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Agent: Writer' }));
  expect(openHandoff).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog', { name: 'Run settings' })).toBeNull();
});

test('spends visible text on the Model when the Agent mark names the Agent', () => {
  render(
    <ComposerRunControl
      label="Claude Code · Opus"
      icon={<AgentIcon agent={{ id: 'claude', name: 'Claude Code' }} />}
    >
      <span />
    </ComposerRunControl>,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(trigger.querySelector('.composer-run-control__agent')).toBeNull();
  expect(
    trigger.querySelector('.composer-run-control__label')?.textContent,
  ).toBe('Opus');
  expect(trigger.getAttribute('aria-label')).toBe('Claude Code · Opus');
});

test('the open panel marks the choice that raised the trigger warning', () => {
  render(
    <ComposerRunControl label="Writer · Sonnet" icon={null}>
      <ComposerChoice
        caption="Permissions"
        value="Full access"
        aria-label="Permissions: Full access"
        safetyLabel="Full access"
      />
      <ComposerChoice
        caption="Model"
        value="Sonnet"
        aria-label="Model: Sonnet"
      />
    </ComposerRunControl>,
  );
  fireEvent.click(screen.getByTestId('run-setup-trigger'));
  const risky = screen.getByRole('button', {
    name: 'Permissions: Full access',
  });
  expect(risky.querySelector('.composer-choice__safety svg')).toBeTruthy();
  // The mark sits beside the value, never inside the visible label text.
  expect(risky.querySelector('.composer-choice__value')?.textContent).toBe(
    'Full access',
  );
  expect(
    screen
      .getByRole('button', { name: 'Model: Sonnet' })
      .querySelector('.composer-choice__safety'),
  ).toBeNull();
});

test('effort follows the model and is dropped when no model is named', () => {
  const view = render(
    <ComposerRunControl label="Writer · Opus" effort="High" icon={null}>
      <span />
    </ComposerRunControl>,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector('.composer-run-control__effort')?.textContent,
  ).toBe(' · High');
  expect(trigger.getAttribute('aria-label')).toBe('Writer · Opus · High');
  view.unmount();
  render(
    <ComposerRunControl label="Writer" effort="High" icon={null}>
      <span />
    </ComposerRunControl>,
  );
  expect(
    screen.getByTestId('run-setup-trigger').getAttribute('aria-label'),
  ).toBe('Writer');
});

test('a route/model label shows its model; the name, the tooltip and the panel keep the route', () => {
  const view = (offeredModels?: string[]) => (
    <ComposerRunControl
      label="OpenCode · zai-coding-plan/GLM-5.4"
      agentLabel="OpenCode"
      modelLabel="zai-coding-plan/GLM-5.4"
      offeredModels={offeredModels}
      effort="High"
      icon={<AgentIcon agent={{ name: 'OpenCode', slug: 'opencode' }} />}
    >
      <ComposerChoice
        caption="Model"
        value="zai-coding-plan/GLM-5.4"
        aria-label="Model: zai-coding-plan/GLM-5.4"
      />
    </ComposerRunControl>
  );
  const result = render(view(['zai-coding-plan/GLM-5.4', 'Opus 5']));
  const trigger = screen.getByTestId('run-setup-trigger');
  const shown = () =>
    trigger.querySelector('.composer-run-control__model')?.textContent;
  expect(shown()).toBe('GLM-5.4');
  expect(trigger.getAttribute('aria-label')).toBe(
    'OpenCode · zai-coding-plan/GLM-5.4 · High',
  );
  expect(trigger.getAttribute('title')).toBe(
    'OpenCode · zai-coding-plan/GLM-5.4 · High',
  );
  fireEvent.click(trigger);
  expect(
    screen.getByRole('button', { name: 'Model: zai-coding-plan/GLM-5.4' }),
  ).toBeTruthy();
  // Two offered models with that name: the route tells them apart.
  result.rerender(view(['zai-coding-plan/GLM-5.4', 'opencode/GLM-5.4']));
  expect(shown()).toBe('zai-coding-plan/GLM-5.4');
});

test('a reply label with no model prop shortens the model it derives', () => {
  render(
    <ComposerRunControl
      label="OpenCode · zai-coding-plan/GLM-5.4"
      icon={<span>marks</span>}
    >
      <span />
    </ComposerRunControl>,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector('.composer-run-control__model')?.textContent,
  ).toBe('GLM-5.4');
  expect(trigger.getAttribute('aria-label')).toBe(
    'OpenCode · zai-coding-plan/GLM-5.4',
  );
});

test("an engine's own agent is named first too, by its mark, and its default is not advice there", () => {
  render(
    <ComposerRunControl
      label="Claude Code · Default (recommended)"
      agentLabel="Claude Code"
      agentFirst
      modelLabel="Default (recommended)"
      icon={
        <AgentIcon
          agent={{ name: 'Claude Code', slug: 'claude', engineId: 'claude' }}
          size="small"
        />
      }
    >
      <span />
    </ComposerRunControl>,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector('.composer-run-control__label')?.textContent,
  ).toBe('Claude Code · Default');
  expect(
    trigger.querySelector(
      '.composer-run-control__agent-mark [data-brand-key="claude"]',
    ),
  ).not.toBeNull();
  // The whole of it stays in the name a screen reader and the tooltip give.
  expect(trigger.getAttribute('aria-label')).toBe(
    'Claude Code · Default (recommended)',
  );
});

test('an engine without a mark of its own keeps the neutral one, never initials', () => {
  render(
    <ComposerRunControl
      label="Local tool · o3"
      agentLabel="Local tool"
      agentFirst
      modelLabel="o3"
      icon={
        <AgentIcon agent={{ name: 'Local tool', slug: 'local' }} size="small" />
      }
    >
      <span />
    </ComposerRunControl>,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(
    trigger.querySelector('.composer-run-control__label')?.textContent,
  ).toBe('Local tool · o3');
  expect(
    trigger.querySelector('.composer-run-control__agent-mark svg'),
  ).not.toBeNull();
});

test('an agent a person made is named first, and the model stays in the accessible name', () => {
  render(
    <ComposerRunControl
      label="Release notes writer · llama3.2:3b"
      agentLabel="Release notes writer"
      agentFirst
      initials
      modelLabel="llama3.2:3b"
      icon={
        <AgentIcon
          agent={{ name: 'Release notes writer', slug: 'release-notes-writer' }}
          size="small"
        />
      }
    >
      <span />
    </ComposerRunControl>,
  );
  const trigger = screen.getByTestId('run-setup-trigger');
  expect(trigger.textContent).toContain('RN');
  expect(trigger.textContent).toMatch(/Release notes writer · llama3\.2:3b/);
  expect(trigger.getAttribute('aria-label')).toBe(
    'Release notes writer · llama3.2:3b',
  );
});
