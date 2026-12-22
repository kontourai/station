/** #6862: the folder a check script runs in is the one its agent works in. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { prepareNoProjectChatScratch } from '../../../services/orchestration/no-project-chat-folder.js';
import { composeCheckScripts } from '../check-script-composition.js';

const makeTempDir = trackTempDirs();

function setup(noProjectChatFolder?: 'home') {
  const home = makeTempDir('station-check-home-');
  const loader = new ConfigLoader({ projectHomeDir: home });
  const checkScripts = composeCheckScripts({
    projectService: {
      listProjects: () => [
        { id: 'p1', slug: 'notes' },
        { id: 'p2', slug: 'bare' },
      ],
      getProject: (slug: string) =>
        slug === 'notes' ? { workingDirectory: '/work/notes' } : {},
    } as never,
    configLoader: {
      getProjectHomeDir: () => home,
      readAppConfigSync: () => loader.readAppConfigSync(),
      loadAppConfig: async () => ({ noProjectChatFolder }),
    } as never,
    conversationFolder: (id) => (id === 'chat-1' ? '/work/tree' : undefined),
  });
  const reserve = vi.fn((): string | undefined => 'conversation:new');
  const folder = (job: Record<string, unknown>) =>
    checkScripts.folderFor(job as never, reserve);
  return { home, reserve, folder, enabled: checkScripts.enabled };
}

test('scripts are off until the Station setting is saved on, and follow each change', () => {
  const { home, enabled } = setup();
  const save = (text: string) => {
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(join(home, 'config', 'app.json'), text);
  };
  expect(enabled()).toBe(false);
  save('{"checkScriptsEnabled":true}');
  expect(enabled()).toBe(true);
  save('{"checkScriptsEnabled":false}');
  expect(enabled()).toBe(false);
  save('{"checkScriptsEnabled":"true"}');
  expect(enabled()).toBe(false);
  // Settings that cannot be read hold a script rather than run it.
  save('{"checkScriptsEnabled":true');
  expect(enabled()).toBe(false);
});

describe('folderFor', () => {
  test('a Project job and a chat in a Project use the Project folder', async () => {
    const { home, folder } = setup();
    expect(await folder({ projectId: 'p1' })).toBe('/work/notes');
    expect(await folder({ projectId: 'p2' })).toBe(
      join(home, 'workspaces', 'bare'),
    );
    expect(
      await folder({
        target: {
          kind: 'dedicated',
          agent: 'a',
          workspace: { kind: 'project', projectSlug: 'notes' },
        },
      }),
    ).toBe('/work/notes');
    await expect(folder({ projectId: 'gone' })).rejects.toThrow(/Project/);
  });

  test('a chat that has run keeps the folder it recorded', async () => {
    const { reserve, folder } = setup();
    const at = (conversationId: string) =>
      folder({ target: { kind: 'conversation', conversationId } });
    expect(await at('chat-1')).toBe('/work/tree');
    await expect(at('chat-2')).rejects.toThrow(/no recorded folder/);
    expect(reserve).not.toHaveBeenCalled();
  });

  test('a first run uses the folder its new chat will get', async () => {
    const target = { kind: 'dedicated', agent: 'a' };
    const { home, folder, reserve } = setup();
    expect(await folder({ target })).toBe(
      await prepareNoProjectChatScratch('conversation:new', home),
    );
    reserve.mockReturnValue(undefined);
    await expect(folder({ target })).rejects.toThrow(/chat folder/);
    expect(await setup('home').folder({ target })).toBe(homedir());
  });

  test('a run without a chat uses the home folder', async () => {
    expect(await setup().folder({})).toBe(homedir());
  });
});
