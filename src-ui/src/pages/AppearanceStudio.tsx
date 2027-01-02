import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  CUSTOM_APPEARANCE_IMAGE_MAX_BYTES,
  type CustomAppearance,
  type CustomAppearanceVisual,
  createCustomAppearanceThemePack,
  parseCustomAppearanceThemePack,
} from '@kontourai/station-contracts/custom-appearance';
import {
  useCustomAppearanceLibraryMutation,
  useCustomAppearanceLibraryQuery,
} from '@kontourai/station-sdk';
import { Field } from '@kontourai/ui/react';
import {
  type CSSProperties,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { ActionRow } from '../components/ActionRow';
import { Button } from '../components/Button';
import { CheckGlyph, PlusGlyph } from '../components/icons/Glyph';
import { SegmentedChoice } from '../components/SegmentedChoice';
import { StationLandscape } from '../components/StationLandscape';
import {
  Empty,
  ErrorState,
  FilteredEmpty,
  SkeletonBlock,
} from '../components/state';
import { Toggle } from '../components/Toggle';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useResolvedThemeMode } from '../hooks/useResolvedThemeMode';
import { useUiLabels } from '../i18n/UiMessages';
import { SCENE_NAMES } from '../lib/appearance-scenes';
import type { ResolvedThemeMode } from '../lib/theme-mode';
import './AppearanceStudio.css';

const failureText = (error: unknown) =>
  error instanceof Error ? error.message : 'Try again.';

export function exportAppearance(appearance: CustomAppearance) {
  const pack = createCustomAppearanceThemePack(appearance);
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(pack)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `${appearance.name.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 80) || 'theme'}.station-theme.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function prepareImage(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error('Choose a PNG, JPEG or WebP image.');
  if (file.size > 20 * 1024 * 1024)
    throw new Error('Choose an image smaller than 20 MB.');
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () =>
        reject(new Error('This image could not be opened.'));
      image.src = url;
    });
    const scale = Math.min(
      1,
      1920 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context)
      throw new Error(
        `Image editing is unavailable ${currentDeviceNoun().location}.`,
      );
    for (let attempt = 0; attempt < 5; attempt++) {
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/webp', 0.82);
      const payload = dataUrl.split(',')[1];
      if (
        payload &&
        Math.ceil((payload.length * 3) / 4) <= CUSTOM_APPEARANCE_IMAGE_MAX_BYTES
      )
        return dataUrl;
      canvas.width = Math.max(1, Math.floor(canvas.width * 0.7));
      canvas.height = Math.max(1, Math.floor(canvas.height * 0.7));
    }
    throw new Error('Choose a smaller image.');
  } finally {
    image.src = '';
    URL.revokeObjectURL(url);
  }
}

function RangeField({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange(value: number): void;
}) {
  const id = useId();
  const display = `${Math.round(value * (unit === '%' ? 100 : 1))}${unit}`;
  return (
    <Field
      className="appearance-studio__slider"
      label={`${label} · ${display}`}
      htmlFor={id}
    >
      <span
        className="appearance-studio__track"
        style={
          {
            '--fill': `${((value - min) / (max - min)) * 100}%`,
          } as CSSProperties
        }
      >
        <input
          id={id}
          className="appearance-studio__range"
          type="range"
          aria-valuetext={display}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      </span>
    </Field>
  );
}

function BackgroundChoices({
  visual,
  onChange,
  chooseImage,
  loading,
}: {
  visual: CustomAppearanceVisual | undefined;
  onChange(visual: CustomAppearanceVisual): void;
  chooseImage(): void;
  loading: boolean;
}) {
  const text = useUiLabels();
  const selected = visual?.background
    ? 'image'
    : visual?.landscape
      ? (visual.scene ?? 'valley')
      : 'plain';
  return (
    <>
      <div className="appearance-studio__backgrounds">
        {(
          [
            ['valley', 'coast'],
            ['dunes', 'plain'],
          ] as const
        ).map((pair) => (
          <div key={pair[0]} className="appearance-studio__pair">
            {pair.map((key) => {
              const scene =
                key === 'valley' || key === 'plain' ? undefined : key;
              return (
                <Button
                  key={key}
                  className="appearance-studio__choice"
                  aria-pressed={selected === key}
                  onClick={() => {
                    // The background in use is not a change: a tap on it,
                    // as when a finger lands there to scroll, previews nothing.
                    if (selected === key) return;
                    onChange({
                      ...visual,
                      scene,
                      landscape:
                        key === 'plain'
                          ? undefined
                          : (visual?.landscape ?? 0.65),
                      background: undefined,
                    });
                  }}
                >
                  <span className="appearance-studio__sample">
                    {key !== 'plain' && <StationLandscape scene={scene} />}
                  </span>
                  <span>
                    {key === 'plain' ? 'Plain' : text(SCENE_NAMES[key])}
                  </span>
                  {selected === key && <CheckGlyph />}
                </Button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="appearance-studio__image">
        {visual?.background && (
          <img src={visual.background.dataUrl} alt="Your background" />
        )}
        <Button pending={loading} onClick={chooseImage}>
          <PlusGlyph />
          {visual?.background ? 'Replace image' : 'Choose image'}
        </Button>
        <span className="appearance-custom__note">PNG, JPEG or WebP</span>
      </div>
    </>
  );
}

export function BackgroundControls({
  quick = false,
  disabled = false,
  visual,
  onChange,
  onPreparing,
}: {
  quick?: boolean;
  disabled?: boolean;
  onPreparing?(preparing: boolean): void;
  visual: CustomAppearanceVisual | undefined;
  onChange(visual: CustomAppearanceVisual): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const fitId = useId();
  const positionId = useId();
  const background = visual?.background;
  // Decoding may outlive this picker or overlap a separate layout edit.
  const current = useRef({ disabled, visual, onChange });
  useLayoutEffect(() => {
    current.current = { disabled, visual, onChange };
  });
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setLoading(true);
    onPreparing?.(true);
    try {
      const dataUrl = await prepareImage(file);
      if (
        !imageInput.current ||
        current.current.disabled ||
        !scope?.isCurrent()
      )
        return;
      current.current.onChange({
        ...current.current.visual,
        scene: undefined,
        landscape: undefined,
        background: { dataUrl, size: 'cover', position: 'center', dim: 0.35 },
      });
    } catch (error) {
      setError(failureText(error));
    } finally {
      setLoading(false);
      onPreparing?.(false);
    }
  };
  return (
    <fieldset
      className="appearance-studio__visual content-stack"
      disabled={disabled || loading}
    >
      <legend className={quick ? 'sr-only' : undefined}>Background</legend>
      <fieldset
        className="appearance-studio__upload content-stack"
        onDragOver={(event) => {
          event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          if (!disabled && !loading) void upload(event.dataTransfer.files[0]);
        }}
      >
        <BackgroundChoices
          visual={visual}
          loading={loading}
          chooseImage={() => imageInput.current?.click()}
          onChange={(next) => {
            setError(null);
            onChange(next);
          }}
        />
        <input
          ref={imageInput}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Background image file"
          hidden
          onChange={(event) => {
            void upload(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </fieldset>
      {error && (
        <ErrorState
          variant="compact"
          title="Image did not load"
          description={error}
          action={
            <Button onClick={() => imageInput.current?.click()}>
              Choose image
            </Button>
          }
        />
      )}
      {!quick && visual?.landscape && (
        <RangeField
          label="Landscape strength"
          value={visual.landscape}
          min={0.05}
          max={1}
          step={0.05}
          unit="%"
          onChange={(landscape) => onChange({ ...visual, landscape })}
        />
      )}
      {!quick && background && (
        <div className="appearance-studio__fields">
          <div className="appearance-studio__image-choice">
            Image size
            <SegmentedChoice<typeof background.size>
              label="Image size"
              name={fitId}
              options={[
                { value: 'cover', label: 'Fill' },
                { value: 'contain', label: 'Fit' },
                { value: 'tile', label: 'Tile' },
              ]}
              preview={(size) => (
                <span
                  aria-hidden="true"
                  className="appearance-studio__crop"
                  style={{
                    backgroundImage: `url("${background.dataUrl}")`,
                    backgroundSize: size === 'tile' ? '40% auto' : size,
                    backgroundPosition: background.position,
                    backgroundRepeat: size === 'tile' ? 'repeat' : 'no-repeat',
                  }}
                />
              )}
              value={background.size}
              onChange={(size) =>
                onChange({ ...visual, background: { ...background, size } })
              }
            />
          </div>
          <div className="appearance-studio__image-choice">
            Image position
            <SegmentedChoice<typeof background.position>
              label="Image position"
              name={positionId}
              options={(
                ['left', 'top', 'center', 'bottom', 'right'] as const
              ).map((value) => ({
                value,
                label: value[0]!.toUpperCase() + value.slice(1),
              }))}
              preview={(position) => (
                <svg
                  aria-hidden="true"
                  className="appearance-studio__anchor"
                  viewBox="0 0 32 24"
                >
                  <circle
                    fill="currentColor"
                    r="3"
                    cx={
                      position === 'left' ? 6 : position === 'right' ? 26 : 16
                    }
                    cy={
                      position === 'top' ? 6 : position === 'bottom' ? 18 : 12
                    }
                  />
                </svg>
              )}
              value={background.position}
              onChange={(position) =>
                onChange({ ...visual, background: { ...background, position } })
              }
            />
          </div>
          <RangeField
            label="Image dimming"
            value={background.dim}
            min={0}
            max={1}
            step={0.05}
            unit="%"
            onChange={(dim) =>
              onChange({ ...visual, background: { ...background, dim } })
            }
          />
        </div>
      )}
    </fieldset>
  );
}

export function AppearanceVisualControls({
  visual,
  onChange,
}: {
  visual: CustomAppearanceVisual | undefined;
  onChange(visual: CustomAppearanceVisual): void;
}) {
  return (
    <div className="appearance-studio__fields">
      <RangeField
        label="Panel opacity"
        value={visual?.panelOpacity ?? 1}
        min={0.5}
        max={1}
        step={0.05}
        unit="%"
        onChange={(panelOpacity) => onChange({ ...visual, panelOpacity })}
      />
      <RangeField
        label="Corner rounding"
        value={visual?.radius ?? 14}
        min={0}
        max={24}
        unit="px"
        onChange={(radius) => onChange({ ...visual, radius })}
      />
      <RangeField
        label="Text size"
        value={visual?.fontSize ?? 14}
        min={12}
        max={20}
        unit="px"
        onChange={(fontSize) => onChange({ ...visual, fontSize })}
      />
    </div>
  );
}

function ThemeThumbnail({
  appearance,
  mode,
}: {
  appearance: CustomAppearance;
  mode: ResolvedThemeMode;
}) {
  const palette =
    appearance.palette[mode] ??
    appearance.palette.dark ??
    appearance.palette.light;
  const colors = {
    ...palette?.roles,
    '--k-action': palette?.accent,
    backgroundColor: 'var(--k-bg)',
    color: 'var(--k-text)',
  };
  return (
    <div
      className="appearance-studio__thumbnail"
      aria-hidden="true"
      style={colors}
    >
      {appearance.visual?.landscape && (
        <StationLandscape scene={appearance.visual.scene} />
      )}
      {appearance.visual?.background && (
        <img src={appearance.visual.background.dataUrl} alt="" />
      )}
      <div
        className="appearance-studio__thumbnail-panel"
        style={{ borderRadius: appearance.visual?.radius }}
      >
        <span
          className="appearance-studio__thumbnail-line"
          style={{ backgroundColor: palette?.accent }}
        />
        <span className="appearance-studio__thumbnail-line" />
        <span className="appearance-studio__thumbnail-line" />
      </div>
    </div>
  );
}

export function AppearanceLibrary({
  disabled,
  onEdit,
  onApply,
}: {
  disabled: boolean;
  onEdit(
    appearance: CustomAppearance | null,
    imported?: boolean,
    savedThemeId?: string,
  ): void;
  onApply(appearance: CustomAppearance): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const mode = useResolvedThemeMode();
  const query = useCustomAppearanceLibraryQuery(scope ?? undefined);
  const mutation = useCustomAppearanceLibraryMutation(scope ?? undefined);
  const [error, setError] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const importPack = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      if (file.size > 2 * 1024 * 1024)
        throw new Error('Choose a theme pack smaller than 2 MB.');
      const result = parseCustomAppearanceThemePack(await file.text());
      if (!result.ok)
        throw new Error(result.violations.map((v) => v.message).join(' '));
      if (scope?.isCurrent()) onEdit(result.value.appearance, true);
    } catch (error) {
      setError(failureText(error));
    }
  };
  const themes =
    query.data?.themes.filter((theme) => !favoritesOnly || theme.favorite) ??
    [];
  return (
    <section
      className="appearance-studio content-stack"
      aria-label="Theme library"
    >
      <h3>Theme library</h3>
      <ActionRow
        overflowLabel="More theme library actions"
        primary={
          <Button disabled={disabled} onClick={() => onEdit(null)}>
            New theme
          </Button>
        }
        secondary={
          <Button
            disabled={disabled}
            onClick={() => importInput.current?.click()}
          >
            Import theme pack
          </Button>
        }
      />
      <input
        ref={importInput}
        type="file"
        accept="application/json,.json"
        hidden
        aria-label="Theme pack file"
        onChange={(event) => {
          void importPack(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      {error && (
        <ErrorState
          variant="compact"
          title="Theme pack did not open"
          description={error}
          action={
            <Button onClick={() => importInput.current?.click()}>
              Choose theme pack
            </Button>
          }
        />
      )}
      {query.isPending && !query.data ? (
        <SkeletonBlock label="Loading theme library" />
      ) : query.isError ? (
        <ErrorState
          variant="compact"
          title="Theme library did not load"
          action={<Button onClick={() => void query.refetch()}>Retry</Button>}
        />
      ) : null}
      {query.data && (
        <>
          {!!query.data.themes.length && (
            <Toggle checked={favoritesOnly} onChange={setFavoritesOnly}>
              Favorites only
            </Toggle>
          )}
          {themes.length === 0 ? (
            favoritesOnly ? (
              <FilteredEmpty
                query="favorites"
                title="Favorites will appear here"
                description="Favorite a saved theme to find it here."
                onClear={() => setFavoritesOnly(false)}
              />
            ) : (
              <Empty
                label="Your themes will appear here"
                description="Save a theme to restore it later."
              />
            )
          ) : (
            <div className="appearance-studio__library">
              {themes.map((theme) => (
                <article
                  className="appearance-studio__card content-stack"
                  data-row-menu=""
                  key={theme.id}
                >
                  <ThemeThumbnail appearance={theme.appearance} mode={mode} />
                  <h4>
                    {theme.name}
                    {theme.favorite && (
                      <span className="appearance-custom__note">
                        {' '}
                        · Favorite
                      </span>
                    )}
                  </h4>
                  <ActionRow
                    overflowLabel={`More actions for ${theme.name}`}
                    primary={
                      <Button
                        variant="primary"
                        disabled={disabled}
                        onClick={() => onApply(theme.appearance)}
                      >
                        Apply
                      </Button>
                    }
                    secondary={
                      <Button
                        onClick={() =>
                          onEdit(
                            { ...theme.appearance, name: theme.name },
                            false,
                            theme.id,
                          )
                        }
                      >
                        Edit
                      </Button>
                    }
                    overflow={[
                      {
                        key: 'favorite',
                        label: 'Favorite',
                        checked: theme.favorite,
                        disabled: mutation.isPending,
                        onSelect: () =>
                          mutation.mutate({
                            kind: 'update',
                            revision: query.data!.revision,
                            id: theme.id,
                            favorite: !theme.favorite,
                          }),
                      },
                      {
                        key: 'duplicate',
                        label: 'Duplicate',
                        disabled: mutation.isPending,
                        onSelect: () =>
                          mutation.mutate({
                            kind: 'save',
                            revision: query.data!.revision,
                            appearance: {
                              ...theme.appearance,
                              name: `${theme.name.slice(0, 73)} copy`,
                            },
                            favorite: false,
                          }),
                      },
                      {
                        key: 'export',
                        label: 'Export theme pack',
                        onSelect: () => exportAppearance(theme.appearance),
                      },
                      {
                        key: 'delete',
                        label: 'Delete',
                        tone: 'danger',
                        disabled: mutation.isPending,
                        onSelect: () =>
                          mutation.mutate({
                            kind: 'remove',
                            revision: query.data!.revision,
                            id: theme.id,
                          }),
                      },
                    ]}
                  />
                </article>
              ))}
            </div>
          )}
        </>
      )}
      {mutation.isError && (
        <ErrorState
          variant="compact"
          title="Theme library did not save"
          description={failureText(mutation.error)}
          action={
            <Button
              onClick={() => {
                mutation.reset();
                void query.refetch();
              }}
            >
              Reload library
            </Button>
          }
        />
      )}
    </section>
  );
}

export function SaveAppearanceToLibrary({
  appearance,
  disabled,
  savedThemeId,
  onSaved,
}: {
  appearance: CustomAppearance;
  disabled: boolean;
  savedThemeId?: string;
  onSaved(id: string): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const query = useCustomAppearanceLibraryQuery(scope ?? undefined);
  const mutation = useCustomAppearanceLibraryMutation(scope ?? undefined);
  const [savedAppearance, setSavedAppearance] = useState<string | null>(null);
  return (
    <div className="content-stack">
      {query.isPending && !query.data && (
        <SkeletonBlock label="Loading theme library" />
      )}
      {query.isError && (
        <ErrorState
          variant="compact"
          title="Theme library did not load"
          action={<Button onClick={() => void query.refetch()}>Retry</Button>}
        />
      )}
      <ActionRow
        overflowLabel="More draft actions"
        primary={
          <Button
            disabled={disabled || !query.data || query.isError}
            pending={mutation.isPending}
            onClick={() => {
              if (query.data)
                mutation.mutate(
                  {
                    kind: 'save',
                    revision: query.data.revision,
                    appearance,
                    id: savedThemeId,
                  },
                  {
                    onSuccess: (next) => {
                      if (!scope?.isCurrent()) return;
                      const canonical =
                        createCustomAppearanceThemePack(appearance).appearance;
                      const saved = next.themes.find(
                        (theme) =>
                          JSON.stringify(theme.appearance) ===
                          JSON.stringify(canonical),
                      );
                      if (saved) {
                        onSaved(saved.id);
                        setSavedAppearance(JSON.stringify(appearance));
                      }
                    },
                  },
                );
            }}
          >
            Save to library
          </Button>
        }
        secondary={
          <Button
            disabled={disabled}
            onClick={() => exportAppearance(appearance)}
          >
            Export theme pack
          </Button>
        }
      />
      {savedAppearance === JSON.stringify(appearance) && (
        <p role="status" className="appearance-custom__note">
          Saved to your theme library.
        </p>
      )}
      {mutation.isError && (
        <ErrorState
          variant="compact"
          title="Theme did not save"
          description={failureText(mutation.error)}
          action={
            <Button
              onClick={() => {
                mutation.reset();
                void query.refetch();
              }}
            >
              Reload library
            </Button>
          }
        />
      )}
    </div>
  );
}
