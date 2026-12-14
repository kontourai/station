import { useCreateTaskMutation, useNavigation } from '@kontourai/station-sdk';
import { useState } from 'react';

function stamp(date: Date) {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

// RFC 5545 lines fold at 75 octets, never in the middle of a code point.
function summaryLine(title: string) {
  const escaped = title.replace(/[\\;,]/g, '\\$&').replace(/[\r\n]+/g, ' ');
  const encoder = new TextEncoder();
  let line = 'SUMMARY:';
  let bytes = line.length;
  for (const char of escaped) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      line += '\r\n ';
      bytes = 1;
    }
    line += char;
    bytes += size;
  }
  return line;
}

function reminder(title: string, when: Date) {
  const calendar = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kontour//Station Meeting Notes//EN',
    'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@station`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(when)}`,
    'DURATION:PT15M',
    summaryLine(title),
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:PT0S',
    'DESCRIPTION:Meeting follow-up',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const link = document.createElement('a');
  link.href = `data:text/calendar;charset=utf-8,${encodeURIComponent(calendar)}`;
  link.download = 'meeting-follow-up.ics';
  link.click();
}

function FollowUp({ item }: { item: string }) {
  const { selectedProject, navigate } = useNavigation();
  const create = useCreateTaskMutation();
  const [text, setText] = useState(item.replace(/[\r\n]+/g, ' '));
  const [time, setTime] = useState('');
  const title = text.trim();
  const date = new Date(time);
  const valid = !!title && title.length <= 240;
  return (
    <li>
      <details>
        <summary>{item}</summary>
        <div className="mn-review">
          <label className="mn-field">
            Follow-up title
            <input
              className="mn-select"
              value={text}
              disabled={create.isPending || create.isSuccess}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {!valid && <small>Enter a title of 1 to 240 characters.</small>}
          {create.data ? (
            <button
              type="button"
              onClick={() =>
                navigate(`/tasks/${encodeURIComponent(create.data.id)}`)
              }
            >
              Open Task in {create.variables?.projectId}
            </button>
          ) : (
            selectedProject && (
              <>
                <small>
                  Only this title will be shared with the Project. Creating a
                  Task does not dispatch it.
                </small>
                <button
                  className="button button--secondary"
                  type="button"
                  disabled={!valid || create.isPending}
                  onClick={() =>
                    create.mutate({ projectId: selectedProject, title })
                  }
                >
                  Create Task in {selectedProject}
                </button>
                {create.error && (
                  <div role="alert">
                    {create.error.message} Check the Project before retrying.
                  </div>
                )}
              </>
            )
          )}
          <div className="mn-actions">
            <label className="mn-field">
              Reminder in local time
              <input
                type="datetime-local"
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </label>
            <button
              className="button button--secondary"
              type="button"
              disabled={!valid || !Number.isFinite(date.getTime())}
              onClick={() => reminder(title, date)}
            >
              Download reminder
            </button>
          </div>
          <small>
            Import the .ics file into your calendar to schedule the alert.
          </small>
        </div>
      </details>
    </li>
  );
}

export function MeetingActions({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <section>
      <strong>Action items</strong>
      <p>Expand an item to review it, create a Task or download a reminder.</p>
      <ul>
        {items.map((item, index) => (
          <FollowUp key={index} item={item} />
        ))}
      </ul>
    </section>
  );
}
