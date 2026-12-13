// @vitest-environment jsdom
import { StationHttpError } from '@kontourai/station-sdk';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WriteOutcome } from '../../components/WriteOutcome';
import { useConfirmedWrite } from '../useConfirmedWrite';

afterEach(cleanup);

const timeout = () => new StationHttpError(504, 'Gateway Timeout');
const refusedBeforeWrite = () =>
  new StationHttpError(409, 'Name already used', { persisted: false });

type Read = 'applied' | 'absent' | 'unknown';

/** A control that saves a name and shows its outcome chip beside it. */
function Harness({
  write,
  readBack,
  refusal,
  replayable,
  onSaved,
  readDeadlineMs,
  clearSavedAfterMs,
}: {
  write: (name: string) => Promise<string>;
  readBack?: (name: string) => Promise<Read>;
  refusal?: Parameters<typeof useConfirmedWrite<string, string>>[0]['refusal'];
  replayable?: boolean;
  onSaved?: (result: string | undefined, name: string) => void;
  readDeadlineMs?: number;
  clearSavedAfterMs?: number;
}) {
  const save = useConfirmedWrite<string, string>({
    write,
    readBack,
    refusal,
    replayable,
    onSaved,
    readDeadlineMs,
    clearSavedAfterMs,
    rereadDelaysMs: [0, 0],
  });
  return (
    <div>
      <button type="button" onClick={() => void save.run('Daily')}>
        Save
      </button>
      <WriteOutcome
        state={save.state}
        onCheck={() => void save.check()}
        onRetry={() => void save.retry()}
        onFix={() => save.reset()}
      />
    </div>
  );
}

async function press(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

describe('useConfirmedWrite', () => {
  it('ends on Saved when the write answers, and says so once', async () => {
    const onSaved = vi.fn();
    render(<Harness write={async () => 'ok'} onSaved={onSaved} />);
    await press('Save');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith('ok', 'Daily');
  });

  it('Saved is a moment: it goes after clearSavedAfterMs', async () => {
    render(<Harness write={async () => 'ok'} clearSavedAfterMs={30} />);
    await press('Save');
    expect(screen.getByText('Saved')).toBeTruthy();
    await vi.waitFor(() => expect(screen.queryByText('Saved')).toBeNull());
  });

  it('a timed-out write is read back, and a read that names its own effect ends Saved without a second write', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const readBack = vi.fn().mockResolvedValue('applied');
    const onSaved = vi.fn();
    render(<Harness write={write} readBack={readBack} onSaved={onSaved} />);
    await press('Save');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith(undefined, 'Daily');
  });

  it('shows Checking… while it reads, not Saving…', async () => {
    let release!: (value: Read) => void;
    const readBack = vi.fn(
      () =>
        new Promise<Read>((resolve) => {
          release = resolve;
        }),
    );
    render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={readBack}
      />,
    );
    await press('Save');
    expect(await screen.findByText('Checking…')).toBeTruthy();
    expect(screen.queryByText('Saving…')).toBeNull();
    await act(async () => release('applied'));
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('a successful read that lacks the effect proves nothing: Couldn’t confirm · Check, never Not saved or Retry', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const readBack = vi.fn().mockResolvedValue('absent');
    render(<Harness write={write} readBack={readBack} />);
    await press('Save');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    expect(screen.queryByText('Not saved')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check' })).toBeTruthy();
    // The hover says what the read found, and is in the status region too.
    expect(screen.getByTitle('Station found nothing saved.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain(
      'Station found nothing saved.',
    );
  });

  it('Check reads again: a stale read after a landed write stays Couldn’t confirm, and a read that names the effect ends Saved', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const readBack = vi
      .fn<(name: string) => Promise<Read>>()
      .mockResolvedValue('absent');
    render(<Harness write={write} readBack={readBack} />);
    await press('Save');
    await screen.findByText("Couldn't confirm");
    await press('Check');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    expect(screen.queryByText('Not saved')).toBeNull();
    readBack.mockResolvedValue('applied');
    await press('Check');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('a write Station promised to replay is sent again by Check when a read cannot settle it', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(timeout())
      .mockResolvedValueOnce('first one');
    render(<Harness write={write} replayable />);
    await press('Save');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    await press('Check');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a write that is not replayable is never sent again by Check', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    render(<Harness write={write} />);
    await press('Save');
    await screen.findByText("Couldn't confirm");
    await press('Check');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('a read that hangs does not answer: it is held to its own deadline', async () => {
    const readBack = vi.fn(() => new Promise<Read>(() => {}));
    render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={readBack}
        readDeadlineMs={20}
      />,
    );
    await press('Save');
    expect(
      await screen.findByText("Couldn't confirm", undefined, { timeout: 3000 }),
    ).toBeTruthy();
    expect(readBack).toHaveBeenCalled();
  });

  it('a refusal Station marked as made before writing is Not saved · Retry, with what it said, and nothing is re-read', async () => {
    const readBack = vi.fn();
    const write = vi
      .fn()
      .mockRejectedValueOnce(refusedBeforeWrite())
      .mockResolvedValueOnce('ok');
    render(<Harness write={write} readBack={readBack} />);
    await press('Save');
    expect(screen.getByText('Not saved')).toBeTruthy();
    expect(screen.getByTitle('It said: Name already used')).toBeTruthy();
    expect(readBack).not.toHaveBeenCalled();
    await press('Retry');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a bare 4xx without the marker is not believed to have stored nothing', async () => {
    render(
      <Harness
        write={vi
          .fn()
          .mockRejectedValue(new StationHttpError(404, 'Not found'))}
        readBack={vi.fn().mockResolvedValue('unknown')}
      />,
    );
    await press('Save');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    expect(screen.queryByText('Not saved')).toBeNull();
  });

  it('a refusal the caller names by its structured code shows its fix in danger, never Retry', async () => {
    render(
      <Harness
        write={vi.fn().mockRejectedValue(refusedBeforeWrite())}
        refusal={() => ({
          retryable: false,
          fix: { chip: 'Name taken', action: 'Rename' },
        })}
      />,
    );
    await press('Save');
    const chip = screen.getByText('Name taken');
    expect(chip.className).toContain('status-pill--negative');
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('the action follows the chip after a · and has the link tone, and the hover is read in the status region', async () => {
    render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={vi.fn().mockResolvedValue('unknown')}
      />,
    );
    await press('Save');
    await screen.findByText("Couldn't confirm");
    const status = screen.getByRole('status');
    expect(status.querySelector('.write-outcome__sep')?.textContent).toBe('·');
    expect(
      status.querySelector('.write-outcome__sep + button')?.className,
    ).toContain('button--link');
    expect(status.textContent).toContain(
      "Station couldn't confirm whether it was saved.",
    );
  });

  it('ignores an answer that arrives after a newer attempt began', async () => {
    let releaseFirst!: (value: string) => void;
    const write = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            releaseFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(refusedBeforeWrite());
    render(<Harness write={write} />);
    await press('Save');
    expect(screen.getByText('Saving…')).toBeTruthy();
    await press('Save');
    expect(screen.getByText('Not saved')).toBeTruthy();
    await act(async () => {
      releaseFirst('late');
    });
    expect(screen.getByText('Not saved')).toBeTruthy();
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('still reports a write that landed after the screen is gone, so its caller can finish', async () => {
    let release!: () => void;
    const write = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve('late');
        }),
    );
    const onSaved = vi.fn();
    const { unmount } = render(<Harness write={write} onSaved={onSaved} />);
    await press('Save');
    unmount();
    await act(async () => {
      release();
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith('late', 'Daily');
  });
});
