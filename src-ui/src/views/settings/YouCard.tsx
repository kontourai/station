import { Input } from '@kontourai/ui/react';
import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { useAccountIdentity } from '../../components/header/AccountIdentity';
import { PageRow } from '../../components/PageRow';
import { PageSection } from '../../components/PageSection';
import { AttachedNotice } from '../../components/state/AttachedNotice';
import { getInitials } from '../../utils/layout';

// Store only a small square crop without the original photo metadata.
async function portrait(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    throw new Error();
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const context = canvas.getContext('2d');
    if (!context) throw new Error();
    const side = Math.min(image.width, image.height);
    context.drawImage(
      image,
      (image.width - side) / 2,
      (image.height - side) / 2,
      side,
      side,
      0,
      0,
      128,
      128,
    );
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    image.close();
  }
}

export function YouCard() {
  const identity = useAccountIdentity();
  return <Profile key={identity.key} identity={identity} />;
}

type Identity = ReturnType<typeof useAccountIdentity>;

function Profile({ identity }: { identity: Identity }) {
  const [editing, setEditing] = useState(false);
  return (
    <PageSection
      region
      title="You"
      className="settings__section"
      bodyClassName="settings__section-body"
    >
      <PageRow
        data-catalog-id="your-profile"
        className="page-row--control-inline"
        icon={
          <span className="app-toolbar__overflow-initials" aria-hidden="true">
            {identity.avatar}
          </span>
        }
        title={identity.name}
        control={
          <Button size="sm" onClick={() => setEditing(true)}>
            Change…
          </Button>
        }
      />
      {editing && (
        <EditProfile identity={identity} close={() => setEditing(false)} />
      )}
    </PageSection>
  );
}

function EditProfile({
  identity,
  close,
}: {
  identity: Identity;
  close: () => void;
}) {
  const { preferences, user, save } = identity;
  const [name, setName] = useState(preferences.name);
  const pictureInput = useRef<HTMLInputElement>(null);
  const [picture, setPicture] = useState(preferences.picture);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const fallback = user?.name || user?.alias || 'Station user';
  return (
    <Dialog
      title="Change name and picture"
      size="sm"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            form="settings-profile"
            disabled={pending}
          >
            Save
          </Button>
        </>
      }
    >
      <form
        id="settings-profile"
        className="settings__section-body"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          if (save({ ...preferences, name: name.trim(), picture })) close();
          else setError('Couldn’t save on this device.');
        }}
      >
        <div className="settings__profile-picture">
          <span className="settings__portrait" aria-hidden="true">
            {picture ? (
              <img src={picture} width={48} height={48} alt="" />
            ) : (
              preferences.avatar || getInitials(name.trim() || fallback)
            )}
          </span>
          <input
            ref={pictureInput}
            type="file"
            hidden
            aria-label="Profile picture"
            accept="image/jpeg,image/png,image/webp"
            disabled={pending}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              event.target.value = '';
              setPending(true);
              setError('');
              try {
                setPicture(await portrait(file));
              } catch {
                setError('Choose a JPEG, PNG or WebP picture.');
              } finally {
                setPending(false);
              }
            }}
          />
          <Button
            type="button"
            disabled={pending}
            onClick={() => pictureInput.current?.click()}
          >
            Change picture
          </Button>
          {picture && (
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => setPicture(undefined)}
            >
              Remove
            </Button>
          )}
        </div>
        <PageRow
          title={<label htmlFor="settings-name">Display name</label>}
          control={
            <Input
              id="settings-name"
              maxLength={48}
              value={name}
              placeholder={fallback}
              onChange={(event) => setName(event.target.value)}
            />
          }
        />
        <AttachedNotice
          notice={
            error
              ? { tone: 'danger', text: error, onDismiss: () => setError('') }
              : null
          }
        >
          <span className="settings__field-hint">Only on this device.</span>
        </AttachedNotice>
      </form>
    </Dialog>
  );
}
