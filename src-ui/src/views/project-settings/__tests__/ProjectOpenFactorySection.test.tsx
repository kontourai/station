/** @vitest-environment jsdom */
/**
 * Project settings → Open Factory against the real route, Feature Preview
 * registry, reader and published Flow Agents inspector, over a copy of the
 * repository's own Factory (#6582).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../../src-server/__test-utils__/temp-dirs.js';
import { createProjectOpenFactoryRoutes } from '../../../../../src-server/routes/projects/project-open-factory-routes.js';
import { FeaturePreviewRegistry } from '../../../../../src-server/services/feature-previews/feature-preview-registry.js';
import { createProjectOpenFactoryReader } from '../../../../../src-server/services/projects/project-open-factory.js';
import { createLogger } from '../../../../../src-server/utils/logger.js';
import { ProjectOpenFactorySection } from '../ProjectOpenFactorySection';

const makeTempDir = trackTempDirs();
const HERE = dirname(fileURLToPath(import.meta.url));
const FACTORY = join(HERE, '../../../../../factory.yaml');
const FOREMAN = join(HERE, '../../../../../workers/foreman/worker.md');
const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

function checkout(): string {
  const root = join(makeTempDir('open-factory-ui-'), 'checkout');
  mkdirSync(join(root, 'workers/foreman'), { recursive: true });
  writeFileSync(join(root, 'factory.yaml'), readFileSync(FACTORY));
  writeFileSync(join(root, 'workers/foreman/worker.md'), readFileSync(FOREMAN));
  return root;
}

async function mount(options: {
  root?: string;
  enabled?: boolean;
  operator?: boolean;
}) {
  const previews = new FeaturePreviewRegistry(
    makeTempDir('open-factory-ui-home-'),
    createLogger({ name: 'preview-test', level: 'error' }),
  );
  const preview = previews.bind({
    id: 'open-factory-inspection',
    label: 'Open Factory inspection',
    description: 'test',
  });
  if (options.enabled ?? true)
    await previews.setEnabled('open-factory-inspection', true);
  const reader = createProjectOpenFactoryReader();
  const app = new Hono().route(
    '/api/projects',
    createProjectOpenFactoryRoutes({
      preview,
      authorize: async (_request, slug) =>
        slug === 'atlas' && (options.operator ?? true)
          ? { projectId: 'project-1', isCurrent: () => true }
          : undefined,
      resolveCheckoutRoot: async () => options.root,
      read: (projectId, root) => reader.read(projectId, root),
    }),
  );
  const authority = {
    apiBase: 'http://factory.test',
    authorityKey: 'operator',
    isCurrent: () => true,
  };
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  const fetch = vi.fn(async (url: string | Request, init?: RequestInit) =>
    app.request(String(url), init),
  );
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const show = () =>
    render(
      <QueryClientProvider client={client}>
        <ProjectOpenFactorySection
          slug="atlas"
          projectId="project-1"
          authority={authority}
        />
      </QueryClientProvider>,
    );
  const mounted = show();
  return {
    fetch,
    previews,
    reopen: () => {
      mounted.unmount();
      show();
    },
  };
}

const factoryReads = (fetch: ReturnType<typeof vi.fn>) =>
  fetch.mock.calls.filter(([url]) => String(url).endsWith('/open-factory'))
    .length;

test('reads nothing until asked, then shows the workflow, its gate and the requested access', async () => {
  const { fetch } = await mount({ root: checkout() });
  expect(factoryReads(fetch)).toBe(0);

  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));

  await screen.findByText('Station change review');
  expect(factoryReads(fetch)).toBe(1);
  expect(screen.getByText('Complete')).toBeTruthy();
  expect(
    screen.getByText(/Inspecting it does not approve running anything/),
  ).toBeTruthy();
  expect(screen.getByText('Not a git checkout')).toBeTruthy();

  const stages = within(screen.getByRole('list', { name: 'Stages' }))
    .getAllByRole('listitem')
    .filter((item) => item.classList.contains('open-factory__stage'));
  expect(
    stages.map(
      (stage) => stage.querySelector('.open-factory__stage-name')?.textContent,
    ),
  ).toEqual([
    'Scope the change',
    'Inspect the diff and evidence',
    'Report the decision',
  ]);
  expect(within(stages[0]).getByText('Inline')).toBeTruthy();
  expect(within(stages[1]).getByText('Human gate')).toBeTruthy();
  expect(within(stages[1]).getByText('maintainer_decision')).toBeTruthy();
  expect(within(stages[2]).getByText('End')).toBeTruthy();

  const worker = screen.getByText('foreman', {
    selector: '.open-factory__stage-name',
  });
  expect(worker).toBeTruthy();
  expect(screen.getByText(/Model auto/)).toBeTruthy();

  // Names, commands and addresses stay folded until asked.
  const reveal = screen.getByRole('button', {
    name: 'Show names and commands',
  });
  expect(reveal.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('kontourai/station')).toBeNull();
  fireEvent.click(reveal);
  expect(reveal.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('kontourai/station')).toBeTruthy();

  // The answer stays put: no re-read on its own.
  fireEvent.focus(window);
  expect(factoryReads(fetch)).toBe(1);
});

test('inspecting again reads the checkout again', async () => {
  const root = checkout();
  const { fetch } = await mount({ root });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('Station change review');
  const yaml = join(root, 'factory.yaml');
  writeFileSync(
    yaml,
    readFileSync(yaml, 'utf8').replace(
      'name: Station change review',
      'name: Renamed review',
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Inspect again' }));
  await screen.findByText('Renamed review');
  expect(factoryReads(fetch)).toBe(2);
});

test('verbatim prompts and conditions render as text, never as markup', async () => {
  const root = checkout();
  const yaml = join(root, 'factory.yaml');
  writeFileSync(
    yaml,
    readFileSync(yaml, 'utf8').replace(
      '      inputs: Base and head revisions of one proposed change.',
      '      inputs: "<img src=x onerror=alert(1)> **bold** [link](javascript:alert(1))"',
    ),
  );
  await mount({ root });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText(
    '<img src=x onerror=alert(1)> **bold** [link](javascript:alert(1))',
  );
  expect(document.querySelector('img')).toBeNull();
  expect(document.querySelector('a[href^="javascript"]')).toBeNull();
});

test('problems name the file, pointer and what to do', async () => {
  const root = checkout();
  const yaml = join(root, 'factory.yaml');
  writeFileSync(
    yaml,
    readFileSync(yaml, 'utf8').replace(
      '      displayName: Report the decision\n      worker: foreman',
      '      displayName: Report the decision\n      worker: reporter',
    ),
  );
  await mount({ root });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  const problems = await screen.findByRole('heading', { name: /Problems/ });
  expect(screen.getByRole('status').textContent).toBe('Invalid');
  const group = problems.closest('section')!;
  expect(within(group).getByText(/reporter/)).toBeTruthy();
  expect(within(group).getByText('factory.yaml')).toBeTruthy();
  expect(
    within(group).getByText('/blueprint/stages/report/worker'),
  ).toBeTruthy();
  expect(within(group).getByText('reference.missing')).toBeTruthy();
});

test('an unsupported runtime dialect says so and shows no inventory', async () => {
  const root = makeTempDir('open-factory-ui-dialect-');
  writeFileSync(
    join(root, 'factory.yaml'),
    'schemaVersion: "v1alpha1"\nname: x\n',
  );
  await mount({ root });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('Unsupported version');
  expect(screen.getByText('Version v1alpha1')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Workflow' })).toBeNull();
});

test('a checkout without factory.yaml, and a Project without a checkout', async () => {
  await mount({ root: makeTempDir('open-factory-ui-empty-') });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('No factory.yaml');
  cleanup();
  await mount({ root: undefined });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('No checkout on this Station');
});

test('preview off and a caller who is not the operator are explained, with a retry', async () => {
  await mount({ root: checkout(), enabled: false });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('Factory inspection is off');
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  cleanup();
  await mount({ root: checkout(), operator: false });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText(/Only this Project’s operator can inspect/);
  expect(screen.queryByText('Station change review')).toBeNull();
});

test('a retry after the preview is turned on shows the Factory', async () => {
  const { previews } = await mount({ root: checkout(), enabled: false });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('Factory inspection is off');
  await previews.setEnabled('open-factory-inspection', true);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() =>
    expect(screen.getByText('Station change review')).toBeTruthy(),
  );
});

test('reopening settings does not reveal the previous read or reuse its admission', async () => {
  const { fetch, previews, reopen } = await mount({ root: checkout() });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('Station change review');
  await previews.setEnabled('open-factory-inspection', false);
  reopen();
  expect(screen.queryByText('Station change review')).toBeNull();
  expect(factoryReads(fetch)).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('Factory inspection is off');
  expect(factoryReads(fetch)).toBe(2);
});

test('a failed read never displays host diagnostics', async () => {
  const { fetch } = await mount({ root: checkout() });
  fetch.mockResolvedValueOnce(
    Response.json({ error: 'Internal path /private/secret' }, { status: 503 }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Inspect factory.yaml' }));
  await screen.findByText('Couldn’t read factory.yaml');
  expect(screen.queryByText(/private\/secret/)).toBeNull();
});
