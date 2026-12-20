import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';

interface AccessChoice {
  selected: boolean;
  onChange: (value: boolean) => void;
  onRequest: () => void;
}

interface StationAccessChoicesProps {
  destination: string;
  sender?: string;
  current: boolean;
  savedTask: boolean;
  blocked: boolean;
  device: AccessChoice;
  tasks: AccessChoice & {
    invitation: boolean;
    available: boolean;
    status: 'success' | 'pending' | 'error';
    name: string;
    onNameChange: (value: string) => void;
  };
  onChooseAnother: () => void;
}

const NAME_LIMIT = 64;

export function StationAccessChoices({
  destination,
  sender,
  current,
  savedTask,
  blocked,
  device,
  tasks,
  onChooseAnother,
}: StationAccessChoicesProps) {
  const deviceAllowed = !savedTask && !tasks.invitation && !current;
  const requestDevice = deviceAllowed && device.selected;
  const requestTasks = tasks.available && tasks.selected;
  const invalidName = requestTasks && tasks.name.trim().length > NAME_LIMIT;
  return (
    <>
      {!savedTask && (
        <label>
          <input
            type="checkbox"
            checked={requestDevice}
            disabled={!deviceAllowed}
            onChange={(event) => device.onChange(event.target.checked)}
          />{' '}
          Use {destination} from this device
        </label>
      )}
      {sender && (
        <label>
          <input
            type="checkbox"
            checked={requestTasks}
            disabled={!tasks.available}
            onChange={(event) => tasks.onChange(event.target.checked)}
          />{' '}
          Let {sender} send work to {destination}
        </label>
      )}
      {sender && !blocked && !current && !tasks.available && (
        <p role="status">
          {tasks.status === 'pending'
            ? 'Checking task access…'
            : tasks.status === 'error'
              ? 'Couldn’t check task access. Reopen setup to try again.'
              : `An operator on ${sender} can connect this Station for tasks.`}
        </p>
      )}
      {current && (
        <p>
          You’re already using this Station. Choose another destination or
          reconnect this device from Stations.
        </p>
      )}
      {!sender && <p>Sending work needs access to a controlling Station.</p>}
      {tasks.invitation && (
        <p>
          This code offers task access. Device access needs its own invitation.
        </p>
      )}
      {requestTasks && (
        <>
          <label className="editor-field">
            Fleet name (optional)
            <input
              className="editor-input"
              value={tasks.name}
              maxLength={NAME_LIMIT}
              aria-invalid={invalidName}
              placeholder="Office"
              onChange={(event) => tasks.onNameChange(event.target.value)}
            />
          </label>
          {invalidName && (
            <ErrorState
              variant="compact"
              title={`Use ${NAME_LIMIT} characters or fewer for the Fleet name.`}
            />
          )}
          <p>
            Review the destination on {sender}. The other Station approves
            access and chooses which Projects can run.
          </p>
        </>
      )}
      <Button
        variant="primary"
        disabled={blocked || invalidName || (!requestDevice && !requestTasks)}
        onClick={() => {
          if (requestTasks) tasks.onRequest();
          if (requestDevice) device.onRequest();
        }}
      >
        {savedTask ? 'Request task access' : 'Request selected access'}
      </Button>
      {!savedTask && (
        <Button onClick={onChooseAnother}>Choose another Station</Button>
      )}
    </>
  );
}
