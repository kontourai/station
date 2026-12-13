import { useRef, useState } from 'react';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';

export function EditNameStory() {
  const [trigger, setTrigger] = useState<HTMLButtonElement>();
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('Release verification');
  const [draft, setDraft] = useState(name);
  const [open, setOpen] = useState(false);

  return (
    <>
      <p>Project name: {name}</p>
      <Button
        onClick={(event) => {
          setTrigger(event.currentTarget);
          setDraft(name);
          setOpen(true);
        }}
      >
        Edit Project name
      </Button>
      <Dialog
        title="Edit Project name"
        closeLabel="Close Edit Project name"
        open={open}
        onClose={() => setOpen(false)}
        initialFocusRef={field}
        returnFocusTarget={trigger}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!draft.trim()}
              onClick={() => {
                setName(draft.trim());
                setOpen(false);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <label htmlFor="story-project-name">Project name</label>
        <input
          ref={field}
          id="story-project-name"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      </Dialog>
    </>
  );
}
