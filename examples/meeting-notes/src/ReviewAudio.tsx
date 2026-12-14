import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './MeetingVisuals';
import { type Clip, clock, type Line } from './recording';

function Player({ clip, seek }: { clip: Clip; seek?: Line }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(clip.audio);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [clip]);
  useEffect(() => {
    const player = audio.current;
    if (!player || !url || !seek || seek.clip !== clip) return;
    player.currentTime = seek.start / 1000;
    void player.play().catch(() => {
      /* Browser may require its play control. */
    });
  }, [seek, url, clip]);
  return (
    url && (
      <div className="mn-player">
        {/* biome-ignore lint/a11y/useMediaCaption: the adjacent timestamped transcript is the accessible text alternative to this audio-only player. */}
        <audio ref={audio} controls src={url} aria-label={clip.source} />
        <a
          href={url}
          download={
            clip.audio instanceof File
              ? clip.audio.name
              : `meeting-${clip.source}-${Math.round(clip.offset)}.${clip.audio.type.includes('webm') ? 'webm' : clip.audio.type.includes('wav') ? 'wav' : 'mp4'}`
          }
        >
          <Icon name="download" />
          Download audio
        </a>
      </div>
    )
  );
}

export function ReviewAudio({
  clips,
  lines,
  onAppend,
  finish,
}: {
  finish: (text: string) => boolean;
  clips: Clip[];
  lines: Line[];
  onAppend: (text: string) => void;
}) {
  const [seek, setSeek] = useState<Line>();
  const [names, setNames] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState(0);
  const [query, setQuery] = useState('');
  const [added, setAdded] = useState(false);
  const ordered = useMemo(
    () =>
      [...lines].sort(
        (a, b) => a.clip.offset + a.start - b.clip.offset - b.start,
      ),
    [lines],
  );
  function format(line: Line) {
    const name = names[line.clip.source]?.trim() || line.clip.source;
    return `[${clock(line.clip.offset + line.start)}] ${name}: ${line.text}`;
  }
  const text = ordered.map(format).join('\n');
  const matches = ordered.filter((line) =>
    format(line).toLowerCase().includes(query.trim().toLowerCase()),
  );
  useEffect(() => {
    if (finish(text)) setAdded(true);
  }, [finish, text]);
  return (
    <div className="mn-review mn-conversation">
      <h3>Review recording</h3>
      <div className="mn-playback">
        <label className="mn-field">
          <select
            aria-label="Audio"
            className="mn-select"
            value={selected}
            onChange={(e) => {
              setSelected(Number(e.target.value));
              setSeek(undefined);
            }}
          >
            {clips.map((clip, i) => (
              <option key={i} value={i}>
                {clock(clip.offset)} · {clip.source}
              </option>
            ))}
          </select>
        </label>
        <Player key={selected} clip={clips[selected]} seek={seek} />
      </div>
      {ordered.length > 0 && (
        <>
          <div className="mn-review-tools">
            <label className="mn-search">
              <Icon name="search" />
              <input
                type="search"
                placeholder="Find in conversation"
                aria-label="Find in conversation"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {Array.from(new Set(clips.map((clip) => clip.source))).map(
              (source) => (
                <label
                  key={source}
                  className="mn-channel"
                  data-channel={source}
                >
                  <Icon name={source === 'Mic' ? 'mic' : 'call'} />
                  <input
                    aria-label={`${source} label`}
                    disabled={added}
                    value={names[source] ?? source}
                    maxLength={60}
                    onChange={(e) =>
                      setNames({ ...names, [source]: e.target.value })
                    }
                  />
                  {!added && <Icon name="edit" />}
                </label>
              ),
            )}
          </div>
          <small>
            Select a line to play it.
            {!added && ' Edit channel names before appending.'}
          </small>
          <div className="mn-lines">
            {matches.map((line) => (
              <button
                type="button"
                key={`${clips.indexOf(line.clip)}-${line.start}`}
                data-channel={line.clip.source}
                aria-current={
                  seek?.clip === line.clip && seek.start === line.start
                }
                onClick={() => {
                  setSelected(clips.indexOf(line.clip));
                  setSeek({ ...line });
                }}
              >
                <span className="mn-stamp">
                  <Icon name="play" />
                  {clock(line.clip.offset + line.start)}
                </span>
                <strong>
                  {names[line.clip.source]?.trim() || line.clip.source}
                </strong>
                <span>{line.text}</span>
              </button>
            ))}
            {!matches.length && (
              <p role="status">No matching lines. Try another word.</p>
            )}
          </div>
          <button
            type="button"
            className="button button--primary"
            disabled={added}
            onClick={() => {
              onAppend(text);
              setAdded(true);
            }}
          >
            <Icon name={added ? 'check' : 'arrow'} />
            {added ? 'Added to transcript' : 'Append all to transcript'}
          </button>
        </>
      )}
    </div>
  );
}
