// @vitest-environment jsdom
import { StationHttpError } from '@kontourai/station-sdk';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettledOutcome } from '../../components/SettledOutcome';
import { toastStore } from '../../contexts/ToastContext';
import { useSettledWrite } from '../useSettledWrite';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const timeout = () => new StationHttpError(504, 'Gateway Timeout');
const refusedBeforeWrite = () =>
  new StationHttpError(409, 'Name already used', { persisted: false });

type Read = 'applied' | 'absent' | 'unknown' | 'untellable';

/** A control that saves a name and shows its outcome chip beside it. */
function Harness({
  write,
  readBack,
  refusal,
  replayable,
  onSaved,
  settle,
  clearSavedAfterMs,
}: {
  write: (name: string) => Promise<string>;
  readBack?: (name: string) => Promise<Read>;
  refusal?: Parameters<typeof useSettledWrite<string, string>>[0]['refusal'];
  replayable?: boolean;
  onSaved?: (result: string | undefined, name: string) => void;
  settle?: Parameters<typeof useSettledWrite<string, string>>[0]['settle'];
  clearSavedAfterMs?: number;
}) {
  const save = useSettledWrite<string, string>({
    write,
    readBack,
    refusal,
    replayable,
    onSaved,
    clearSavedAfterMs,
    what: (name) => `The name ${name}`,
    settle: {
      pausesMs: [10],
      slowAfterMs: 60,
      decideAfterMs: 5_000,
      ...settle,
    },
  });
  return (
    <div>
      <button type="button" onClick={() => void save.run('Daily')}>
        Save
      </button>
      <SettledOutcome
        state={save.state}
        onRetry={() => void save.retry()}
        onFix={() => save.reset()}
      />
      <button type="button" onClick={() => save.reset()}>
        Close
      </button>
    </div>
  );
}

/** A form with one field, filled again from what was kept. */
function Form({
  write,
  readBack,
  reopen,
}: {
  write: (name: string) => Promise<string>;
  readBack: (name: string) => Promise<Read>;
  reopen?: () => void;
}) {
  const [name, setName] = useState('');
  const save = useSettledWrite<string, string>({
    write,
    readBack,
    what: (sent) => `The name ${sent}`,
    settle: { pausesMs: [10], slowAfterMs: 60, decideAfterMs: 5_000 },
    keep: {
      key: 'form',
      restore: (sent) => {
        setName(sent);
        return sent;
      },
      reopen,
    },
  });
  return (
    <div>
      <input
        aria-label="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button type="button" onClick={() => void save.run(name)}>
        Save
      </button>
      <button type="button" onClick={() => save.reset()}>
        Close
      </button>
      <SettledOutcome state={save.state} onRetry={() => void save.retry()} />
    </div>
  );
}

async function press(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
}

const strip = () =>
  document.querySelector<HTMLElement>('.settled-outcome > [data-tone]')!;

describe('useSettledWrite', () => {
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

  it('says Saving…, then that no answer came, and ends Saved by itself', async () => {
    const readBack = vi
      .fn<(name: string) => Promise<Read>>()
      .mockResolvedValue('absent');
    const write = vi.fn().mockRejectedValue(timeout());
    render(
      <Harness
        write={write}
        readBack={readBack}
        settle={{ slowAfterMs: 700 }}
      />,
    );
    await press('Save');
    // A quick answer shows no message in between.
    expect(screen.queryByText('Saving…')).toBeNull();
    expect(await screen.findByText('Saving…')).toBeTruthy();
    expect(
      await screen.findByText(
        'No answer yet. Station is finding out how it ended.',
      ),
    ).toBeTruthy();
    // Nothing to press while Station finds out.
    expect(within(strip()).queryByRole('button')).toBeNull();
    readBack.mockResolvedValue('applied');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('says so while the Station does not answer', async () => {
    render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))}
      />,
    );
    await press('Save');
    expect(
      await screen.findByText(
        'No answer yet. Station isn’t answering right now. This goes on when it does.',
      ),
    ).toBeTruthy();
  });

  it('stops looking once the person has seen that nothing can tell, and left', async () => {
    const readBack = vi.fn(async (): Promise<Read> => 'untellable');
    const view = render(
      <Harness
        write={() => Promise.reject(new TypeError('Failed to fetch'))}
        readBack={readBack}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^No answer\./)).toBeTruthy();
    // While it is on screen it goes on, so it can still end Saved.
    const seen = readBack.mock.calls.length;
    await waitFor(() =>
      expect(readBack.mock.calls.length).toBeGreaterThan(seen),
    );
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const left = readBack.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(readBack.mock.calls.length).toBe(left);
  });

  it('a missing effect is never called Not saved: after a long while the person may decide, and it can still end Saved', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    const readBack = vi
      .fn<(name: string) => Promise<Read>>()
      .mockResolvedValue('absent');
    render(
      <Harness
        write={write}
        readBack={readBack}
        settle={{ decideAfterMs: 100 }}
      />,
    );
    await press('Save');
    expect(await screen.findByText(/^Not saved yet\./)).toBeTruthy();
    expect(screen.queryByText(/^Not saved:/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save again' })).toBeTruthy();
    readBack.mockResolvedValue('applied');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('a write Station promised to replay is sent again by itself', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(timeout())
      .mockResolvedValueOnce('first one');
    const onSaved = vi.fn();
    render(<Harness write={write} replayable onSaved={onSaved} />);
    await press('Save');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith('first one', 'Daily');
  });

  it('a refusal the Station marked is believed whatever its status', async () => {
    const write = vi.fn().mockRejectedValue(
      new StationHttpError(503, 'Installing is not set up here', {
        persisted: false,
      }),
    );
    render(<Harness write={write} />);
    await press('Save');
    expect(
      await screen.findByText('Not saved: Installing is not set up here.'),
    ).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('a write that only takes long is still saving, and nobody is asked', async () => {
    let answer = (_result: unknown) => {};
    render(
      <Harness
        write={() =>
          new Promise((resolve) => {
            answer = resolve;
          })
        }
        readBack={vi.fn().mockResolvedValue('absent')}
      />,
    );
    await press('Save');
    expect(await screen.findByText('Still saving…')).toBeTruthy();
    expect(within(strip()).queryByRole('button')).toBeNull();
    await act(async () => answer('done'));
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  it('sent again and refused: the record tells, because the first one may have landed', async () => {
    const write = vi
      .fn()
      .mockRejectedValueOnce(timeout())
      .mockRejectedValue(
        new StationHttpError(409, 'The revision moved on', {
          persisted: false,
        }),
      );
    const readBack = vi
      .fn<(name: string) => Promise<Read>>()
      .mockResolvedValueOnce('absent')
      .mockResolvedValue('applied');
    render(<Harness write={write} readBack={readBack} replayable />);
    await press('Save');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(screen.queryByText(/^Not saved/)).toBeNull();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a write that nothing can look up asks at once, and is sent again only by the person', async () => {
    const write = vi.fn().mockRejectedValue(timeout());
    render(<Harness write={write} />);
    await press('Save');
    expect(await screen.findByText(/^No answer\./)).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
    write.mockResolvedValueOnce('ok');
    await press('Save again');
    expect(await screen.findByText('Saved')).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a refusal Station marked as made before writing is Not saved · Save again, with what it said, and nothing is re-read', async () => {
    const readBack = vi.fn();
    const write = vi
      .fn()
      .mockRejectedValueOnce(refusedBeforeWrite())
      .mockResolvedValueOnce('ok');
    render(<Harness write={write} readBack={readBack} />);
    await press('Save');
    expect(screen.getByText('Not saved: Name already used.')).toBeTruthy();
    expect(strip().dataset.tone).toBe('warning');
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    expect(readBack).not.toHaveBeenCalled();
    await press('Save again');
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
    expect(await screen.findByText(/^No answer yet/)).toBeTruthy();
    expect(screen.queryByText(/^Not saved/)).toBeNull();
  });

  it('a refusal for want of permission is red, says why and offers no second try', async () => {
    render(
      <Harness
        write={vi.fn().mockRejectedValue(
          new StationHttpError(403, 'Only the owner can change this.', {
            persisted: false,
          }),
        )}
      />,
    );
    await press('Save');
    expect(
      screen.getByText('Not saved: Only the owner can change this.'),
    ).toBeTruthy();
    expect(strip().dataset.tone).toBe('danger');
    expect(screen.queryByRole('button', { name: 'Save again' })).toBeNull();
  });

  it('a reason only a developer can read stands behind Details', async () => {
    const raw = 'spawn /usr/local/bin/reports ENOENT';
    render(
      <Harness
        write={vi
          .fn()
          .mockRejectedValue(
            new StationHttpError(400, raw, { persisted: false }),
          )}
      />,
    );
    await press('Save');
    expect(screen.getByText('Not saved.')).toBeTruthy();
    expect(screen.queryByText(raw)).toBeNull();
    await press('Details');
    expect(screen.getByText(raw)).toBeTruthy();
    await press('Less');
    expect(screen.queryByText(raw)).toBeNull();
  });

  it('a refusal the caller names by its structured code shows its fix in danger, never Save again', async () => {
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
    expect(screen.getByText('Name taken: Name already used.')).toBeTruthy();
    expect(strip().dataset.tone).toBe('danger');
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save again' })).toBeNull();
  });

  it('says in the status region what may have happened, with the action beside it', async () => {
    render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={vi.fn().mockResolvedValue('untellable')}
      />,
    );
    await press('Save');
    await screen.findByText(/^No answer\./);
    expect(screen.getByRole('status').textContent).toBe(
      'No answer. Station’s answer got lost. It may have been saved.',
    );
    expect(
      within(strip()).getByRole('button', { name: 'Save again' }).className,
    ).toContain('button--link');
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
    expect(await screen.findByText(/aving…/)).toBeTruthy();
    await press('Save');
    expect(screen.getByText(/^Not saved:/)).toBeTruthy();
    await act(async () => {
      releaseFirst('late');
    });
    expect(screen.getByText(/^Not saved:/)).toBeTruthy();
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

  it('goes on finding out after the person left, and tells them only when it was not saved', async () => {
    const toast = vi.spyOn(toastStore, 'show');
    const readBack = vi
      .fn<(name: string) => Promise<Read>>()
      .mockResolvedValue('absent');
    const onSaved = vi.fn();
    const landed = render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={readBack}
        onSaved={onSaved}
      />,
    );
    await press('Save');
    landed.unmount();
    readBack.mockResolvedValue('applied');
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(toast).not.toHaveBeenCalled();

    const lost = render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={vi.fn().mockResolvedValue('absent')}
        settle={{ decideAfterMs: 100 }}
      />,
    );
    await press('Save');
    lost.unmount();
    await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0]?.[0]).toContain('The name Daily');
    toast.mockRestore();
  });

  it('closing the control does not stop it: a write that then lands is reported, and the chip is gone', async () => {
    const readBack = vi
      .fn<(name: string) => Promise<Read>>()
      .mockResolvedValue('absent');
    const onSaved = vi.fn();
    render(
      <Harness
        write={vi.fn().mockRejectedValue(timeout())}
        readBack={readBack}
        onSaved={onSaved}
      />,
    );
    await press('Save');
    await screen.findByText(/^No answer yet/);
    await press('Close');
    expect(screen.queryByText(/^No answer yet/)).toBeNull();
    readBack.mockResolvedValue('applied');
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Saved')).toBeNull();
  });

  describe('what was typed', () => {
    const type = (value: string) =>
      fireEvent.change(screen.getByLabelText('Name'), { target: { value } });
    const field = () => screen.getByLabelText<HTMLInputElement>('Name').value;

    it('comes back after a reload and goes on finding out, without sending it again', async () => {
      const lost = vi.fn().mockRejectedValue(timeout());
      const readBack = vi
        .fn<(name: string) => Promise<Read>>()
        .mockResolvedValue('absent');
      const before = render(<Form write={lost} readBack={readBack} />);
      type('Daily');
      await press('Save');
      before.unmount();

      const write = vi.fn(async () => 'again');
      render(<Form write={write} readBack={readBack} />);
      await screen.findByText(/^(Saving…|No answer yet)/);
      expect(field()).toBe('Daily');
      readBack.mockResolvedValue('applied');
      expect(await screen.findByText('Saved')).toBeTruthy();
      expect(write).not.toHaveBeenCalled();
      expect(sessionStorage).toHaveLength(0);
    });

    it('is offered again when the change is refused after the person left', async () => {
      const toast = vi.spyOn(toastStore, 'show');
      const reopen = vi.fn();
      let refuse = (_: unknown) => {};
      const write = vi.fn(
        () =>
          new Promise<string>((_, reject) => {
            refuse = reject;
          }),
      );
      const readBack = vi.fn().mockResolvedValue('unknown');
      const before = render(
        <Form write={write} readBack={readBack} reopen={reopen} />,
      );
      type('Daily');
      await press('Save');
      before.unmount();
      await act(async () => refuse(refusedBeforeWrite()));
      await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
      const [again] = toast.mock.calls[0]?.[3] ?? [];
      expect(again?.label).toBe('Open it again');
      again?.onClick();
      expect(reopen).toHaveBeenCalledTimes(1);

      render(<Form write={write} readBack={readBack} />);
      expect(await screen.findByText(/^Not saved:/)).toBeTruthy();
      expect(field()).toBe('Daily');
      // Put away by the person: it does not come back.
      await press('Close');
      expect(sessionStorage).toHaveLength(0);
      toast.mockRestore();
    });
  });
});
