import { useEffect, useMemo, useRef, useState } from 'react';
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
      <div className="mn-actions">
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
  useEffect(() => {
    if (finish(text)) setAdded(true);
  }, [finish, text]);
  return (
    <div className="mn-review">
      <label className="mn-field">
        Audio
        <select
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
      {ordered.length > 0 && (
        <>
          <div className="mn-actions">
            {Array.from(new Set(clips.map((clip) => clip.source))).map(
              (source) => (
                <label key={source} className="mn-field">
                  {source} label
                  <input
                    className="mn-select"
                    disabled={added}
                    value={names[source] ?? source}
                    maxLength={60}
                    onChange={(e) =>
                      setNames({ ...names, [source]: e.target.value })
                    }
                  />
                </label>
              ),
            )}
            <label className="mn-field">
              Find in conversation
              <input
                type="search"
                className="mn-select"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
          <div className="mn-lines">
            {ordered.map(
              (line) =>
                format(line).toLowerCase().includes(query.toLowerCase()) && (
                  <button
                    type="button"
                    key={`${clips.indexOf(line.clip)}-${line.start}`}
                    onClick={() => {
                      setSelected(clips.indexOf(line.clip));
                      setSeek({ ...line });
                    }}
                  >
                    {format(line)}
                  </button>
                ),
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
            {added ? 'Added to transcript' : 'Append all to transcript'}
          </button>
        </>
      )}
    </div>
  );
}
