// @vitest-environment jsdom

import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const request = vi.fn<typeof fetch>();
const rulesPath = '/api/projects/demo/knowledge/ns/rules';
const file = {
  id: 'main',
  namespace: 'rules',
  filename: 'project-rules.md',
  chunkCount: 2,
  createdAt: '',
};
const other = { ...file, id: 'other', filename: 'other.md' };
const reply = (data: unknown) => Response.json({ success: true, data });
const refusal = () =>
  Response.json(
    { success: false, error: 'private storage detail' },
    { status: 503 },
  );
const button = (name: string) => screen.getByRole('button', { name });
const calls = () =>
  request.mock.calls.map(([url, init]) => [
    init?.method ?? 'GET',
    new URL(String(url)).pathname,
    init?.body && JSON.parse(String(init.body)),
  ]);

// File browsing is independent of saving the selected folder.
vi.mock('../../../components/PathAutocomplete', () => ({
  PathAutocomplete: ({
    id,
    value,
    onChange,
  }: {
    id: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <input id={id} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

// Store permissions and records have their own mounted owner tests.
vi.mock('../ProjectKnowledgeStores', () => ({
  ProjectKnowledgeStores: () => null,
}));

import { ProjectKnowledgeSection } from '../ProjectKnowledgeSection';

function renderSection(
  props: Partial<React.ComponentProps<typeof ProjectKnowledgeSection>> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProjectKnowledgeSection
        slug="demo"
        docs={[]}
        namespaces={[
          { id: 'rules', label: 'Rules', behavior: 'inject', builtIn: true },
        ]}
        {...props}
      />
    </QueryClientProvider>,
  );
}

describe('ProjectKnowledgeSection', () => {
  beforeEach(() => {
    const authority = {
      apiBase: 'https://station.test',
      authorityKey: 'operator',
      isCurrent: () => true,
    };
    _setApiBase(authority.apiBase);
    setClientCredentialResolver(() => ({
      origin: authority.apiBase,
      requestAuthority: authority,
    }));
    request.mockReset().mockRejectedValue(new Error('Unexpected request'));
    vi.stubGlobal('fetch', request);
  });

  afterEach(() => {
    cleanup();
    setClientCredentialResolver(undefined);
    _setApiBase('');
    vi.unstubAllGlobals();
  });

  test('the index counts documents and chunks independently', () => {
    renderSection({ knowledgeStatus: { documentCount: 1, totalChunks: 2 } });
    expect(screen.getByText('1 document · 2 chunks')).toBeTruthy();
  });

  test('a saved directory document opens in its original namespace without a new scan', async () => {
    request.mockResolvedValueOnce(reply({ content: 'Saved project text' }));
    renderSection({
      docs: [
        {
          ...other,
          source: 'directory-scan',
          namespace: 'code',
          filename: 'src/example.ts',
        },
      ],
    });
    expect(screen.getByText('Saved from a directory scan.')).toBeTruthy();
    expect(button('Remove src/example.ts')).toBeTruthy();
    expect(calls()).toEqual([]);
    fireEvent.click(button('Open src/example.ts'));
    expect(await screen.findByText('Saved project text')).toBeTruthy();
    expect(calls()).toEqual([
      ['GET', '/api/projects/demo/knowledge/ns/code/other/content', undefined],
    ]);
  });

  test('opening migration makes no request and retry stays scoped to this Project', async () => {
    request.mockResolvedValueOnce(refusal()).mockResolvedValueOnce(
      reply({
        documentsMigrated: 1,
        chunksIndexed: 2,
        namespacesProcessed: ['rules'],
        namespaceResults: [
          { projectSlug: 'demo', namespace: 'rules', status: 'ok' },
        ],
      }),
    );
    renderSection({ docs: [file] });
    fireEvent.click(screen.getByText('Migrate existing knowledge'));
    expect(calls()).toEqual([]);
    fireEvent.click(button('Copy and index'));
    const guidance = 'Check the destination library before trying again.';
    expect(await screen.findByText(guidance)).toBeTruthy();
    fireEvent.click(button('Copy and index'));
    expect(await screen.findByText('Migrated 1 document.')).toBeTruthy();
    expect(screen.queryByText(guidance)).toBeNull();
    expect(calls()).toEqual(
      Array(2).fill([
        'POST',
        '/api/knowledge/migrate',
        { projectSlug: 'demo' },
      ]),
    );
  });

  test('a missing embedding provider directs the operator to setup before retrying', async () => {
    request.mockResolvedValueOnce(
      Response.json(
        { success: false, code: 'no_embedding_provider', error: 'Unavailable' },
        { status: 400 },
      ),
    );
    renderSection({ docs: [file] });
    fireEvent.click(screen.getByText('Migrate existing knowledge'));
    fireEvent.click(button('Copy and index'));
    expect(await screen.findByText(/Customize → Providers/)).toBeTruthy();
    expect(screen.queryByText(/Check the destination library/)).toBeNull();
  });

  test('a refused rules read cannot expose an empty editor and Retry loads that document (#771)', async () => {
    request
      .mockResolvedValueOnce(refusal())
      .mockResolvedValueOnce(reply({ content: 'Original rules' }));
    renderSection({ docs: [file, other] });
    fireEvent.click(button('Rules'));
    expect(await screen.findByText("Couldn't load project rules")).toBeTruthy();
    expect(screen.queryByText('private storage detail')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(button('Retry'));
    expect(await screen.findByDisplayValue('Original rules')).toBeTruthy();
    expect(calls()).toEqual(
      Array(2).fill(['GET', `${rulesPath}/main/content`, undefined]),
    );
  });

  test('a failed edit keeps the exact draft and retries in place without deleting or combining rules', async () => {
    const original = 'First paragraph.\n\nSecond paragraph.\n';
    const content = `${original}One more instruction.`;
    request
      .mockResolvedValueOnce(reply({ content: original }))
      .mockResolvedValueOnce(refusal())
      .mockResolvedValueOnce(reply(file))
      .mockResolvedValueOnce(reply({ content }));
    renderSection({ docs: [other, file] });
    fireEvent.click(button('Rules'));
    const editor = await screen.findByRole('textbox', {
      name: 'Project rules',
    });
    expect((editor as HTMLTextAreaElement).value).toBe(original);
    fireEvent.change(editor, { target: { value: content } });
    fireEvent.click(button('Save Rules'));
    expect(await screen.findByText("Couldn't save project rules")).toBeTruthy();
    expect((editor as HTMLTextAreaElement).value).toBe(content);
    fireEvent.click(button('Save Rules'));
    await waitFor(() => expect(screen.queryByText('Discard draft')).toBeNull());
    expect(calls()).toEqual([
      ['GET', `${rulesPath}/main/content`, undefined],
      ['PUT', `${rulesPath}/main`, { content }],
      ['PUT', `${rulesPath}/main`, { content }],
      ['GET', `${rulesPath}/main/content`, undefined],
    ]);
    expect((editor as HTMLTextAreaElement).value).toBe(content);
  });

  test('a new rules document is created separately and changing categories protects a dirty draft', async () => {
    request.mockResolvedValueOnce(reply(file));
    renderSection({ docs: [other, { ...file, namespace: 'default' }] });
    fireEvent.click(button('Rules'));
    const editor = screen.getByRole('textbox', { name: 'Project rules' });
    fireEvent.change(editor, { target: { value: 'New rules' } });
    fireEvent.click(button('All'));
    fireEvent.click(button('Cancel'));
    expect(screen.getByDisplayValue('New rules')).toBeTruthy();
    fireEvent.click(button('All'));
    fireEvent.click(button('Discard'));
    fireEvent.click(button('Rules'));
    expect(screen.queryByDisplayValue('New rules')).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Separate rules' },
    });
    fireEvent.click(button('Save Rules'));
    await waitFor(() =>
      expect(calls()).toEqual([
        [
          'POST',
          `${rulesPath}/upload`,
          { filename: 'project-rules.md', content: 'Separate rules' },
        ],
      ]),
    );
  });

  test('selection stays in the visible category and a refused removal stays open for retry', async () => {
    request.mockResolvedValueOnce(refusal()).mockResolvedValueOnce(reply({}));
    const { container } = renderSection({
      docs: [other, { ...file, namespace: 'default' }],
    });
    expect(
      container.querySelector('button input,button button,[role=button] input'),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Select all files in Documents' }),
    );
    expect(button('Remove 2')).toBeTruthy();
    fireEvent.click(button('Rules'));
    expect(screen.queryByRole('button', { name: /^Remove \d/ })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select other.md' }));
    fireEvent.click(button('Remove 1'));
    expect(screen.getByRole('alertdialog').textContent).toContain('other.md');
    fireEvent.click(button('Cancel'));
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(button('Remove 1'));
    fireEvent.click(button('Remove'));
    await waitFor(() =>
      expect(screen.getByRole('alertdialog').textContent).toContain(
        'Try again in a moment.',
      ),
    );
    fireEvent.click(button('Remove'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(calls()).toEqual(
      Array(2).fill([
        'DELETE',
        '/api/projects/demo/knowledge/other',
        undefined,
      ]),
    );
    expect(screen.queryByRole('button', { name: 'Remove 1' })).toBeNull();
  });

  test('only custom categories offer storage changes and clearing a folder sends an explicit reset after confirmation', async () => {
    request.mockResolvedValueOnce(refusal()).mockResolvedValueOnce(reply({}));
    renderSection({
      namespaces: [
        { id: 'rules', label: 'Rules', behavior: 'inject', builtIn: true },
        {
          id: 'manuals',
          label: 'Manuals',
          behavior: 'rag',
          storageDir: '/example/manuals',
        },
        { id: 'faq', label: 'FAQ', behavior: 'rag', writeFiles: false },
      ],
    });
    fireEvent.click(button('Rules'));
    expect(screen.queryByLabelText('Storage folder')).toBeNull();
    fireEvent.click(button('Manuals'));
    const path = screen.getByLabelText('Storage folder');
    expect(
      (screen.getByLabelText('Write files') as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.change(path, { target: { value: '' } });
    fireEvent.blur(path);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(button('Save storage'));
    expect(
      await screen.findByText("Couldn't save storage settings"),
    ).toBeTruthy();
    expect((path as HTMLInputElement).value).toBe('');
    fireEvent.click(button('Save storage'));
    await waitFor(() =>
      expect(screen.queryByText("Couldn't save storage settings")).toBeNull(),
    );
    await waitFor(() =>
      expect((button('Save storage') as HTMLButtonElement).disabled).toBe(true),
    );
    expect(calls()).toEqual(
      Array(2).fill([
        'PUT',
        '/api/projects/demo/knowledge/namespaces/manuals',
        { storageDir: '', writeFiles: true },
      ]),
    );
    fireEvent.click(button('FAQ'));
    expect(
      (screen.getByLabelText('Write files') as HTMLInputElement).checked,
    ).toBe(false);
  });

  test('a document whose text was lost says so, and what to do', async () => {
    renderSection({ docs: [{ ...other, textLost: true }] });
    const open = button('Open other.md');
    expect(open.textContent).toContain('Text lost');
    expect(open.textContent).not.toContain('chunk');
    fireEvent.click(open);
    expect(
      await screen.findByText(/Remove it from the list, then add it again\./),
    ).toBeTruthy();
    expect(screen.queryByText('This document is empty.')).toBeNull();
    expect(calls()).toEqual([]);
  });

  test('opening a document again hides the prior body on denial and offers a fresh read', async () => {
    request
      .mockResolvedValueOnce(reply({ content: 'Private initial body' }))
      .mockResolvedValueOnce(refusal())
      .mockResolvedValueOnce(reply({ content: 'Current body' }));
    renderSection({ docs: [{ ...other, filename: 'source.txt' }] });
    const open = button('Open source.txt');
    fireEvent.click(open);
    expect(await screen.findByText('Private initial body')).toBeTruthy();
    fireEvent.click(button('Close knowledge document'));
    fireEvent.click(open);
    expect(screen.queryByText('Private initial body')).toBeNull();
    expect(await screen.findByText("Couldn't load this document")).toBeTruthy();
    expect(screen.queryByText('Private initial body')).toBeNull();
    fireEvent.click(button('Retry'));
    expect(await screen.findByText('Current body')).toBeTruthy();
    expect(calls()).toEqual(
      Array(3).fill(['GET', `${rulesPath}/other/content`, undefined]),
    );
  });

  test('renders and retries a knowledge document list failure', () => {
    const onRetryDocs = vi.fn();
    renderSection({
      docsError: true,
      docsFailure: new Error('knowledge list unavailable'),
      onRetryDocs,
    });

    expect(screen.getByText("Couldn't load project knowledge")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('knowledge list unavailable')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetryDocs).toHaveBeenCalledTimes(1);
  });

  test('renders the specific error when an uploaded file fails', async () => {
    request.mockResolvedValueOnce(refusal());
    renderSection();

    const input = document.querySelector('input[type="file"]');
    expect(input).toBeTruthy();
    const file = new File(['hello'], 'notes.md', { type: 'text/markdown' });
    Object.defineProperty(file, 'text', {
      value: () => Promise.resolve('hello'),
    });
    fireEvent.change(input!, {
      target: { files: [file] },
    });

    expect(await screen.findByText("Couldn't upload notes.md")).toBeTruthy();
    expect(screen.getByText('notes.md: Try again in a moment.')).toBeTruthy();
    expect(
      screen
        .getByText('notes.md: Try again in a moment.')
        .closest('[role="alert"]'),
    ).toBeTruthy();
  });
});
