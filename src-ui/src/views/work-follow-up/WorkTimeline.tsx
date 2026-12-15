import type { WorkItem } from '@kontourai/station-contracts/work-follow-up';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { pullLabel } from './work-follow-up-model';

export function WorkTimeline({ item }: { item: WorkItem }) {
  const [limit, more] = useState(10);
  const events: { at: string; text: string }[] = [];
  const add = (at: string | undefined, text: string) => {
    if (at) events.push({ at, text });
  };
  if (item.task) {
    add(item.task.taskCreatedAt, 'Task created');
    add(item.task.endedAt, 'Task ended');
    for (const ref of item.task.references) add(ref.at, `Linked ${ref.label}`);
  }
  for (const chat of item.chats)
    add(chat.at, `Chat updated · ${chat.title ?? chat.agent ?? chat.state}`);
  for (const p of item.pulls) {
    const label = pullLabel(p);
    add(p.linkedAt, `Linked ${label}`);
    add(
      p.snapshot?.observedAt,
      `${label} · ${p.snapshot?.head?.slice(0, 8) ?? 'Status checked'}`,
    );
    add(p.snapshot?.mergedAt, `Merged ${label}`);
    if (!p.snapshot?.mergedAt) add(p.snapshot?.closedAt, `Closed ${label}`);
    add(p.feedback?.since, `Feedback · ${label}`);
    for (const wait of p.waits)
      add(wait.since, `Waiting for ${wait.until} · ${label}`);
  }
  for (const note of item.commitments)
    for (const entry of note.history)
      add(
        entry.at,
        (entry.complete ? 'Completed' : 'Follow-up') +
          ' · ' +
          entry.next +
          ' · ' +
          entry.owner +
          ' · ' +
          entry.resume +
          (entry.due ? ` · due ${entry.due.slice(0, 10)}` : '') +
          (entry.tracker ? ` · ${entry.tracker}` : ''),
      );
  events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return (
    <details>
      <summary>Activity · {events.length}</summary>
      <ol className="work-trail">
        {events.slice(0, limit).map((e) => (
          <li key={JSON.stringify([e.at, e.text])}>
            <time dateTime={e.at}>{new Date(e.at).toLocaleString()}</time>
            {e.text}
          </li>
        ))}
      </ol>
      {limit < events.length && (
        <Button onClick={() => more(limit + 20)}>Show earlier activity</Button>
      )}
    </details>
  );
}
