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

type Confirm = 'applied' | 'not-applied' | 'unknown';

/** A control that saves a name and shows its outcome chip beside it. */
function Harness({
  write,
  readBack,
  refusal,
  idempotent,
  onSaved,
}: {
  write: (name: string) => Promise<string>;
  readBack?: (name: string) => Promise<Confirm>;
  refusal?: Parameters<typeof useConfirmedWrite<string, string>>[0]['refusal'];
  idempotent?: boolean;
  onSaved?: (result: string | undefined, name: string) => void;
}) {
  const save = useConfirmedWrite<string, string>({
    write,
    readBack,
    refusal,
    idempotent,
    onSaved,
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

  it('checks a timed-out write before inviting anything, and ends Saved when it landed', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const confirm = vi.fn().mockResolvedValue('applied');
    const onSaved = vi.fn();
    render(<Harness write={write} readBack={confirm} onSaved={onSaved} />);
    await press('Save');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith('Daily');
    expect(onSaved).toHaveBeenCalledWith(undefined, 'Daily');
    expect(screen.queryByText('Retry')).toBeNull();
  });

  it('reads Couldn’t confirm · Check when the re-reads cannot tell, never Retry', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const confirm = vi
      .fn()
      .mockResolvedValueOnce('not-applied')
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('not-applied');
    render(<Harness write={write} readBack={confirm} />);
    await press('Save');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    expect(
      screen.getByTitle("Station couldn't confirm whether it was saved."),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    // The unknown outcome asked three times (the write, then two re-reads at
    // most) and never wrote a second time.
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('Check settles an unknown outcome from a fresh read', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const confirm = vi
      .fn()
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('applied');
    render(<Harness write={write} readBack={confirm} />);
    await press('Save');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    await press('Check');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('Check that finds nothing says so and offers Retry', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const confirm = vi
      .fn()
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('unknown')
      .mockResolvedValueOnce('not-applied');
    render(<Harness write={write} readBack={confirm} />);
    await press('Save');
    await screen.findByText("Couldn't confirm");
    await press('Check');
    expect(screen.getByText('Not saved')).toBeTruthy();
    expect(
      screen.getByTitle('It said: Station found nothing saved.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('without a way to ask, an idempotent write is checked by sending it again', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(timeout())
      .mockResolvedValueOnce('first one');
    render(<Harness write={write} idempotent />);
    await press('Save');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    await press('Check');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a refusal the Station made before writing is Not saved · Retry, with what it said, and nothing is re-read', async () => {
    const confirm = vi.fn();
    const write = vi
      .fn()
      .mockRejectedValueOnce(refusedBeforeWrite())
      .mockResolvedValueOnce('ok');
    render(<Harness write={write} readBack={confirm} />);
    await press('Save');
    expect(screen.getByText('Not saved')).toBeTruthy();
    expect(screen.getByTitle(/^It said: /)).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
    await press('Retry');
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a 4xx without the Station’s own marker is not believed to have stored nothing', async () => {
    const write = vi
      .fn()
      .mockRejectedValue(new StationHttpError(400, 'Bad request'));
    const confirm = vi.fn().mockResolvedValue('unknown');
    render(<Harness write={write} readBack={confirm} />);
    await press('Save');
    expect(await screen.findByText("Couldn't confirm")).toBeTruthy();
    expect(screen.queryByText('Not saved')).toBeNull();
  });

  it('a refusal a retry cannot change shows its fix instead of Retry', async () => {
    const onFix = vi.fn();
    const write = vi.fn().mockRejectedValue(refusedBeforeWrite());
    render(
      <Harness
        write={write}
        refusal={() => ({
          retryable: false,
          fix: { chip: 'Name taken', action: 'Rename' },
        })}
        onSaved={onFix}
      />,
    );
    await press('Save');
    expect(screen.getByText('Name taken')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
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
