// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { clear, entries, set } from 'idb-keyval';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { workspacePaneHostStorageKey } from '../../workspace-panes/workspacePaneHostStorage';
import { authorityPersistenceKey } from '../authorityNamespace';
import { forgetStation } from '../forgetStation';
import { configureOfflineReading, readOfflineReading } from '../offlineReading';
import {
  allowStationQueries,
  buildPersistOptions,
  queryPersistenceStore,
} from '../queryPersistence';

const key = (station: string, who = 'operator') =>
  authorityPersistenceKey(
    `v1|env=${station}|principal=human:${who}|grant=operator`,
  );
const cache = (...slugs: string[]) =>
  JSON.stringify({
    clientState: {
      queries: [
        {
          queryKey: ['projects'],
          state: { data: slugs.map((slug) => ({ id: `id-${slug}`, slug })) },
        },
        { queryKey: ['agents'], state: { data: [{ slug: 'an-agent' }] } },
      ],
    },
  });
// The keys the pane host itself writes, so a changed format fails here.
const pane = (projectId: string, taskId?: string) =>
  workspacePaneHostStorageKey(
    taskId
      ? { kind: 'task', taskId, projectId, layoutId: 'layout' }
      : { kind: 'project', projectId, layoutId: 'layout' },
    'doc',
  );
const savedKeys = async () =>
  (await entries<string, string>(queryPersistenceStore()))
    .map(([k]) => k)
    .sort();

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  await clear(queryPersistenceStore());
});

describe('forgetting a Station that refused this browser', () => {
  test('removes its caches and layouts, and nothing of another Station or the person', async () => {
    const store = queryPersistenceStore();
    await set(key('here'), cache('launch', 'shared-name'), store);
    await set(key('here', 'teammate'), cache('budget'), store);
    await set(key('elsewhere'), cache('garden', 'shared-name'), store);
    // One Station's identity can start another's.
    await set(key('here-too'), cache('attic'), store);
    for (const project of [
      'launch',
      'budget',
      'shared-name',
      'garden',
      'attic',
    ])
      localStorage.setItem(pane(project), '{}');
    localStorage.setItem(pane('id-launch', 'task-1'), '{}');
    localStorage.setItem(pane('garden', 'launch'), '{}');
    localStorage.setItem('station:workspace-pane-host:v2:ambient:dock', '{}');
    localStorage.setItem('station-device-settings-v1', '{"theme":"dark"}');
    sessionStorage.setItem('station-room-draft:launch', 'my unsent words');

    await forgetStation('here');

    expect(await savedKeys()).toEqual(
      [key('elsewhere'), key('here-too')].sort(),
    );
    expect(Object.keys(localStorage).sort()).toEqual(
      [
        pane('shared-name'),
        pane('garden'),
        pane('attic'),
        pane('garden', 'launch'),
        'station:workspace-pane-host:v2:ambient:dock',
        'station-device-settings-v1',
      ].sort(),
    );
    expect(sessionStorage.getItem('station-room-draft:launch')).toBe(
      'my unsent words',
    );
  });

  test('one that was cut off can be repeated: what names the layouts goes last', async () => {
    await set(key('here'), cache('launch'), queryPersistenceStore());
    localStorage.setItem(pane('launch'), '{}');
    let layoutStillThere: boolean | undefined;
    const remove = vi
      .spyOn(IDBObjectStore.prototype, 'delete')
      .mockImplementationOnce(() => {
        layoutStillThere = localStorage.getItem(pane('launch')) !== null;
        throw new Error('the page is gone');
      });
    await expect(forgetStation('here')).rejects.toThrow('the page is gone');
    remove.mockRestore();
    expect(layoutStillThere).toBe(false);
    expect(await savedKeys()).toEqual([key('here')]);

    await forgetStation('here');
    expect(await savedKeys()).toEqual([]);
  });

  test('a delayed save cannot bring the cache back until the Station accepts the browser again', async () => {
    const { persister } = buildPersistOptions({
      key: key('returning'),
      throttleTime: 0,
    });
    const other = buildPersistOptions({ key: key('other'), throttleTime: 0 });
    const client = {
      timestamp: Date.now(),
      buster: '',
      clientState: { mutations: [], queries: [] },
    };
    await forgetStation('returning');
    await persister.persistClient(client);
    await other.persister.persistClient(client);
    await expect.poll(savedKeys).toEqual([key('other')]);

    allowStationQueries('returning', true);
    await persister.persistClient(client);
    await expect.poll(savedKeys).toEqual([key('other'), key('returning')]);
  });

  test.each([
    ['here', false],
    ['here-too', true],
  ])('copies for offline reading from %s stay: %s', async (station, stays) => {
    const namespace = `v1|env=${station}|principal=human:me|grant=operator`;
    await configureOfflineReading(namespace, 'device', true, () => true);
    await forgetStation('here');
    expect((await readOfflineReading(namespace)).enabled).toBe(stays);
  });

  test('a cache that cannot be read is still removed', async () => {
    await set(key('here'), 'not json', queryPersistenceStore());
    localStorage.setItem(pane('launch'), '{}');
    await forgetStation('here');
    expect(await savedKeys()).toEqual([]);
    expect(localStorage.getItem(pane('launch'))).toBe('{}');
  });
});
