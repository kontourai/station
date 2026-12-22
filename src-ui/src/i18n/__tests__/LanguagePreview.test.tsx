/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { MarkdownRenderer } from '../../components/chat/MarkdownRenderer';
import { InboxEmpty } from '../../components/chat-dock/InboxEmpty';
import { StartComposer } from '../../components/chat-start/StartComposer';
import { PageFrame } from '../../components/page-frame/PageFrame';
import { usePageHeader } from '../../components/page-frame/page-frame-context';
import {
  UsageSharingChoices,
  UsageSharingIncluded,
} from '../../components/UsageSharingChoices';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { ScheduleEmptyState } from '../../views/schedule/ScheduleEmptyState';
import { getScheduleStarterTemplates } from '../../views/schedule/utils';
import { SettingsPageRow } from '../../views/settings/SettingsPageRow';
import { SettingsSection } from '../../views/settings/SettingsSection';
import {
  matchingSettingsRows,
  settingsRow,
} from '../../views/settings/settings-catalog';
import ja from '../catalog.ja';
import { LocaleProvider } from '../LocaleContext';

afterEach(() => {
  cleanup();
  deviceSettingsStore.resetMany([
    'developerToolsEnabled',
    'experimentalLanguage',
  ]);
});

function Draft() {
  const [prompt, setPrompt] = useState('');
  return (
    <StartComposer
      prompt={prompt}
      onPromptChange={setPrompt}
      agent={{ status: 'ready', needsSetup: false }}
      onOpenAgents={() => undefined}
      project={{ status: 'ready', label: 'Home', isGlobal: false }}
      onOpenProject={() => undefined}
      canStart={false}
      pending={false}
      onStart={() => undefined}
    />
  );
}

test('switching languages preserves an open draft and a project whose name is also a navigation label', async () => {
  render(
    <LocaleProvider>
      <Draft />
    </LocaleProvider>,
  );
  const field = screen.getByRole('textbox', {
    name: 'What would you like done?',
  });
  fireEvent.change(field, { target: { value: 'بالعربية /test main.ts' } });
  act(() => {
    deviceSettingsStore.set('experimentalLanguage', 'ar');
  });
  const form = await screen.findByRole('form', { name: 'بدء العمل' });
  expect(form.dir).toBe('rtl');
  expect(screen.getByRole('textbox', { name: 'ما الذي تريد إنجازه؟' })).toBe(
    field,
  );
  expect(field.dir).toBe('auto');
  expect(screen.getByDisplayValue('بالعربية /test main.ts')).toBe(field);
  expect(
    screen.getByRole('button', { name: /المشروع: .*Home/ }).textContent,
  ).toContain('Home');
  act(() => deviceSettingsStore.set('experimentalLanguage', 'es'));
  expect(
    await screen.findByRole('button', { name: 'Proyecto: Home' }),
  ).toBeTruthy();
  expect(form.dir).toBe('ltr');
  expect(screen.getByDisplayValue('بالعربية /test main.ts')).toBe(field);
});

function UserTitle() {
  usePageHeader({ title: 'Settings' });
  return null;
}

test('frame titles and Inbox actions translate while a published user title stays verbatim', async () => {
  deviceSettingsStore.set('experimentalLanguage', 'es');
  const showAll = vi.fn();
  render(
    <LocaleProvider>
      <PageFrame spec={{ title: 'Settings' }} routeIdentity="settings">
        <InboxEmpty filtered onShowAll={showAll} />
      </PageFrame>
      <PageFrame spec={{ title: 'Board' }} routeIdentity="board">
        <UserTitle />
      </PageFrame>
    </LocaleProvider>,
  );
  expect(await screen.findByRole('heading', { name: 'Ajustes' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Mostrar todo' }));
  expect(showAll).toHaveBeenCalledOnce();
});

test('a Japanese search finds the matching row and section outside Appearance', async () => {
  deviceSettingsStore.set('experimentalLanguage', 'ja');
  const matches = matchingSettingsRows('チャットの文字サイズ', {
    locale: { locale: 'ja', translation: ja },
  });
  render(
    <LocaleProvider>
      <SettingsSection
        title="Chat"
        icon={null}
        id="section-chat"
        matches={matches}
      >
        <SettingsPageRow {...settingsRow('chat-font-size')} />
        <SettingsPageRow {...settingsRow('reply-signature')} />
      </SettingsSection>
    </LocaleProvider>,
  );
  expect(await screen.findByText('チャットの文字サイズ')).toBeTruthy();
  expect(screen.getByText('チャット').lang).toBe('ja');
  expect(screen.queryByText('返信の署名')).toBeNull();
});

test('mixed chat paragraphs determine their own direction and preserve literal code for browser translators', () => {
  const { container } = render(
    <MarkdownRenderer>
      {'مرحبا `git status`\n\nEnglish reply\n\n```\nls -la\n```'}
    </MarkdownRenderer>,
  );
  expect(Array.from(container.querySelectorAll('p'), (p) => p.dir)).toEqual([
    'auto',
    'auto',
  ]);
  expect(
    Array.from(container.querySelectorAll('code'), (code) => [
      code.dir,
      code.getAttribute('translate'),
      code.textContent?.trim(),
    ]),
  ).toEqual([
    ['ltr', 'no', 'git status'],
    ['ltr', 'no', 'ls -la'],
  ]);
});

test('translated automation templates keep their schedule and prompt when selected', async () => {
  deviceSettingsStore.set('experimentalLanguage', 'ja');
  const select = vi.fn();
  render(
    <LocaleProvider>
      <ScheduleEmptyState onSelectTemplate={select} />
    </LocaleProvider>,
  );
  const row = await screen.findByRole('button', {
    name: /^リポジトリの日次まとめ/,
  });
  expect(row.textContent).toContain('月曜から金曜 8:00');
  fireEvent.click(row);
  const [digest] = getScheduleStarterTemplates();
  expect(select).toHaveBeenCalledExactlyOnceWith({
    name: 'リポジトリの日次まとめ',
    schedule: digest.schedule,
    prompt: digest.prompt,
  });
});

test('the usage prompt translates its radio group and instructions without changing the destination or consent value', async () => {
  const choose = vi.fn();
  deviceSettingsStore.set('experimentalLanguage', 'es');
  render(
    <LocaleProvider>
      <UsageSharingChoices
        value="lite"
        onChange={choose}
        host="Home"
        data={{ events: {} }}
      />
    </LocaleProvider>,
  );
  expect(
    await screen.findByRole('group', { name: 'Compartir datos de uso' }),
  ).toBeTruthy();
  expect(screen.getByText('También se comparte con: Home')).toBeTruthy();
  expect(
    screen.getByText('Sin envío automático de datos de uso.'),
  ).toBeTruthy();
  expect(choose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'No compartir' }));
  expect(choose).toHaveBeenCalledExactlyOnceWith('off');
  expect(document.documentElement.lang).toBe('es');
  act(() => deviceSettingsStore.set('experimentalLanguage', 'ar'));
  await screen.findByRole('group', { name: 'مشاركة بيانات الاستخدام' });
  expect(document.documentElement.lang).toBe('ar');
  expect(screen.getByText('مشاركة بيانات الاستخدام').dir).toBe('auto');
  act(() => deviceSettingsStore.set('experimentalLanguage', 'off'));
  expect(screen.getByRole('group', { name: 'Usage sharing' })).toBeTruthy();
  expect(choose).toHaveBeenCalledTimes(1);
});

test('a template can reorder an inserted label and keep its punctuation and mixed scripts intact', async () => {
  deviceSettingsStore.set('experimentalLanguage', 'ja');
  render(
    <LocaleProvider>
      <UsageSharingIncluded data={{ events: {} }} saveLabel="Save {0} $&" />
    </LocaleProvider>,
  );
  expect(
    await screen.findByText(
      '共有内容を確認してから「Save {0} $&」を選んで詳細なデータの共有を確定してください。',
    ),
  ).toBeTruthy();
});
