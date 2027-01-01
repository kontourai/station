import {
  personalLayoutsKey,
  usePersonalLayoutsQuery,
  usePluginPaneAppsCapability,
  usePluginsQuery,
} from '@kontourai/station-sdk';
import {
  createPersonalLayout,
  getPersonalLayout,
} from '@kontourai/station-sdk/client';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Input } from '@kontourai/ui/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { boardPath } from '../../app-shell/board-route';
import { Button } from '../../components/Button';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import type { ReviewScope } from './WorkReview';
import type { ReviewView } from './work-review-model';

interface Props {
  scope: ReviewScope;
  view: ReviewView;
  change: (patch: Partial<ReviewView>) => void;
  name?: string;
  onNavigate?: () => void;
}

function Companion({ scope, view, change, onNavigate }: Props) {
  const id = useId();
  const { navigate } = useNavigationActions();
  const enabled = useSurfaceVisibilityFlags().has('pane-apps');
  const capability = usePluginPaneAppsCapability(enabled);
  const supported = enabled && !capability.isError && capability.data === true;
  const layouts = usePersonalLayoutsQuery({
    enabled: supported,
    refetchInterval: 0,
  });
  const plugins = usePluginsQuery({
    enabled: supported && !!layouts.data?.some((app) => app.plugin),
    refetchOnMount: 'always',
    retry: false,
  });
  const apps =
    supported && !layouts.error && !plugins.error
      ? (layouts.data?.filter(
          (app) =>
            !app.subject &&
            app.plugin &&
            plugins.data?.some(
              (plugin) =>
                plugin.name === app.plugin &&
                'hasBundle' in plugin &&
                plugin.hasBundle &&
                !plugin.browserDisabled &&
                plugin.installationReadiness?.state === 'ready',
            ),
        ) ?? [])
      : [];
  const selected = apps.find(
    (item) => item.id === view.app?.id && item.slug === view.app.slug,
  );
  const open = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!selected || !scope.isCurrent()) throw Error('App unavailable');
      const app = await getPersonalLayout(scope.apiBase, selected.slug, {
        requestScope: scope,
      });
      if (
        app.id !== selected.id ||
        app.slug !== selected.slug ||
        app.config.plugin !== selected.plugin ||
        app.subject ||
        app.paneReferences?.unavailableTabIds.length ||
        !Array.isArray(app.config.tabs) ||
        !app.config.tabs.length
      )
        throw Error('App unavailable');
      return app.slug;
    },
  });
  const checking =
    capability.isFetching ||
    (supported && (layouts.isFetching || plugins.isFetching));
  if (!view.app && !apps.length) return null;
  const unavailable = view.app && (!selected || open.isError);
  return (
    <div className="work-review__controls">
      <AttachedNotice
        id={id}
        notice={
          checking
            ? { tone: 'info', text: 'Checking app availability…' }
            : unavailable
              ? {
                  tone: 'warning',
                  text: 'App unavailable. You can still inspect Tasks here.',
                }
              : null
        }
      >
        <ChoiceMenu
          label="Separate app"
          showLabel
          describedBy={checking || unavailable ? id : undefined}
          disabled={checking || open.isPending}
          placeholder={checking ? 'Checking…' : 'Unavailable'}
          value={view.app?.id ?? ''}
          options={[
            { id: '', label: 'None' },
            ...apps.map((app) => ({ id: app.id, label: app.name })),
          ]}
          onChange={(value) => {
            open.reset();
            const app = apps.find((item) => item.id === value);
            change({ app: app ? { id: app.id, slug: app.slug } : undefined });
          }}
        />
      </AttachedNotice>
      {selected && !checking && (
        <Button
          disabled={open.isPending}
          onClick={() =>
            open.mutate(undefined, {
              onSuccess: (slug) => {
                if (scope.isCurrent()) {
                  onNavigate?.();
                  navigate(boardPath(slug));
                }
              },
            })
          }
        >
          Open app
        </Button>
      )}
    </div>
  );
}

export function ReviewDestination(props: Props) {
  const { scope, name, view, onNavigate } = props;
  const id = useId();
  const { navigate } = useNavigationActions();
  const client = useQueryClient();
  const [label, setLabel] = useState<string>();
  const [slug, setSlug] = useState(() => `review-${randomCorrelationId()}`);
  const save = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!scope.isCurrent() || !label?.trim()) throw Error('View unavailable');
      return createPersonalLayout(
        scope.apiBase,
        {
          slug,
          name: label.trim(),
          subject:
            view.projects.length === 1
              ? { kind: 'project', projectSlug: view.projects[0].slug }
              : undefined,
          config: { workReview: view },
        },
        { requestScope: scope },
      );
    },
    onSuccess: () => {
      if (scope.isCurrent())
        void client.invalidateQueries({
          queryKey: personalLayoutsKey(),
          exact: true,
        });
    },
  });
  const { DiscardModal } = useUnsavedGuard(
    label !== undefined && !save.isSuccess,
  );
  return (
    <>
      <Companion {...props} />
      {save.isSuccess ? (
        <div>
          <Button
            onClick={() => {
              onNavigate?.();
              navigate(boardPath(save.data.slug));
            }}
          >
            Open saved view
          </Button>
          <Button
            onClick={() => {
              setLabel(`${save.data.name} copy`);
              setSlug(`review-${randomCorrelationId()}`);
              save.reset();
            }}
          >
            Save a private copy
          </Button>
        </div>
      ) : label === undefined ? (
        <div>
          <Button
            onClick={() => setLabel(name ? `${name} copy` : 'Blocked Tasks')}
          >
            {name ? 'Save a private copy' : 'Save as my view'}
          </Button>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <p>
            Only you can open this view. It saves your choices and reads current
            work on each visit.
          </p>
          <div className="work-review__controls">
            <label htmlFor={`${id}name`}>
              View name
              <Input
                id={`${id}name`}
                required
                maxLength={80}
                disabled={save.isPending}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <Button
              type="button"
              disabled={save.isPending}
              onClick={() => setLabel(undefined)}
            >
              Cancel
            </Button>
            <AttachedNotice
              notice={
                save.isError
                  ? {
                      tone: 'warning',
                      text: 'Could not confirm the save. Check your private views and Project policy.',
                    }
                  : null
              }
            >
              <Button
                type="submit"
                variant="primary"
                disabled={!label.trim() || save.isPending}
              >
                Save privately
              </Button>
            </AttachedNotice>
          </div>
        </form>
      )}
      <DiscardModal />
    </>
  );
}
