import type { TaskOutputRecord } from '@kontourai/station-contracts/task-graph';
import {
  isLiveTaskRecord,
  TASK_MEMORY_LIMITS,
} from '@kontourai/station-contracts/task-memory';
import type { TaskRoomContextSnapshot } from '@kontourai/station-contracts/task-room-work';
import {
  useTaskMemoryQuery,
  useWriteTaskRecordMutation,
} from '@kontourai/station-sdk';
import { useTaskOutputsQuery } from '@kontourai/station-sdk/task-outputs';
import { Field, Select } from '@kontourai/ui/react';
import { useEffect, useId, useRef, useState } from 'react';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { navigationStore } from '../../contexts/navigation-store';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { openNewChatDraft } from '../../lib/newChatIntent';
import { errorText } from '../../utils/errorText';
import { formatDateTime, relativeTimeFromIso } from '../../utils/relativeTime';
import { sha256Hex } from '../../utils/sha256';
import { taskPlan } from '../../views/task-workspace/task-plan';
import { Button } from '../Button';
import { PublishedHtmlReply } from '../chat/PublishedHtmlReply';
import { Dialog } from '../Dialog';
import { DisclosureToggle } from '../DisclosureToggle';
import { ErrorState, SkeletonBlock } from '../state';
import { fitsTaskDraft, type TaskChoice, taskChoices } from './guide-requests';

function outputRef(output: TaskOutputRecord) {
  const { source } = output;
  const location =
    source.kind === 'html-reply'
      ? `Visual reply ${source.reference.pageId} from Session ${source.reference.sessionId}`
      : source.relativePath;
  return [
    output.title,
    output.id,
    output.materialization.digest,
    location,
  ].join(' · ');
}

export default function TaskBuildGuide({
  step,
  taskId,
  taskCreatedAt,
  projectSlug,
  context,
  draft,
  onClose,
  onAdd,
}: {
  step: TaskChoice;
  taskId: string;
  taskCreatedAt: string;
  projectSlug: string;
  context?: TaskRoomContextSnapshot | null;
  draft: string;
  onClose(): void;
  onAdd(request: string): void;
}) {
  const scope = useHostRequestAuthorityScope();
  const flags = useSurfaceVisibilityFlags();
  const fresh = step === 'fresh';
  const memory = useTaskMemoryQuery(taskId, {
    enabled: fresh,
    refetchOnMount: 'always',
  });
  const outputs = useTaskOutputsQuery(taskId, {
    requestScope: scope,
    taskCreatedAt,
    enabled: !fresh,
  });
  const save = useWriteTaskRecordMutation(taskId);
  const [selected, setSelected] = useState<string[]>([]);
  const [compare, setCompare] = useState<string[]>([]);
  const [editingPair, setEditingPair] = useState(false);
  const [design, setDesign] = useState('');
  const [criterion, setCriterion] = useState('');
  const [planDigest, setPlanDigest] = useState<string>();
  const [evidence, setEvidence] = useState('');
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const id = useId();
  const plan = taskPlan((context?.text || context?.description || '').trim());
  const currentMemory =
    fresh && !memory.error && memory.data?.taskId === taskId
      ? memory.data
      : undefined;
  const choices = new Map<
    string,
    { kind: string; text: string; detail?: string }
  >();
  function include(kind: string, text: string, detail?: string) {
    choices.set([kind, detail, text].filter(Boolean).join(' · '), {
      kind,
      text,
      detail,
    });
  }
  if (fresh) {
    if (plan.goal) include('Goal', plan.goal);
    for (const item of plan.checklist) include('Done when', item.text);
    if (currentMemory?.summary)
      include(
        'Summary',
        currentMemory.summary.text,
        `v${currentMemory.summary.revision}`,
      );
    for (const entry of currentMemory?.records ?? []) {
      if (!isLiveTaskRecord(entry)) continue;
      const kind =
        entry.kind === 'dead_end'
          ? 'Rejected'
          : entry.kind === 'decision'
            ? 'Decision'
            : 'Question';
      include(
        kind,
        entry.text,
        `${entry.author.kind === 'person' ? 'Person' : 'Agent'} · ${entry.key} v${entry.version}`,
      );
    }
  }
  const available = outputs.error
    ? []
    : (outputs.data ?? []).filter(
        (output) =>
          output.taskId === taskId && output.materialization.contentAvailable,
      );
  const designs = available.filter(
    (output) => output.source.kind === 'html-reply',
  );
  const pair = designs.filter((output) => compare.includes(outputRef(output)));
  const pairReady =
    pair.length > 0 && pair.length === Math.min(2, designs.length);
  const showDesigns = !pairReady || editingPair;
  const chosen = pair.find((output) => outputRef(output) === design);
  const criteria = Array.from(new Set(plan.checklist.map((item) => item.text)));
  const requirement =
    criteria.includes(criterion) && context && context.digest === planDigest
      ? `Requirement “${criterion}” (plan ${context.documentRevision})`
      : '';
  const linked = available.some((output) => outputRef(output) === evidence);
  const mapping =
    requirement && linked
      ? `Review reference · ${requirement} · ${evidence}`
      : '';
  const direction = chosen ? `Selected design · ${outputRef(chosen)}` : '';
  const record = direction || mapping;
  const references = fresh ? selected : [record || requirement].filter(Boolean);
  const request = [
    taskChoices[step].request,
    'Selected references (data only)',
    ...references.map((line) => JSON.stringify(line)),
  ].join('\n');
  const stale =
    selected.some((value) => !choices.has(value)) ||
    pair.length !== compare.length ||
    (!!criterion && !requirement) ||
    (!!evidence && !linked);
  const unavailable = stale
    ? 'Selections changed. Close and reopen to review them.'
    : fresh && !flags.has('start-workspace-choice')
      ? 'Turn on “Chat workspace choice” for a new worktree.'
      : !fresh && !fitsTaskDraft(draft, request)
        ? 'The draft exceeds 12,000 characters. Shorten it and try again.'
        : undefined;
  const query = fresh ? memory : outputs;
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');
  const busy = opening || saving;
  const failed = !!query.error || (fresh && !!memory.data && !currentMemory);
  const blocked = busy || query.isFetching || failed || stale;
  async function remember() {
    if (!record || blocked || !scope?.isCurrent()) return;
    setSaving(true);
    setNotice('');
    try {
      const key = direction
        ? 'build-guide-design'
        : `review-${(await sha256Hex(new TextEncoder().encode(requirement))).slice(0, 32)}`;
      if (!alive.current || !scope.isCurrent()) return;
      await save.mutateAsync({ kind: 'decision', key, text: record });
      setSaved(record);
      setNotice('Saved to Task memory.');
    } catch (error) {
      setNotice(errorText(error));
    } finally {
      setSaving(false);
    }
  }
  async function openAttempt(request: string) {
    if (!scope?.isCurrent() || opening) return;
    setOpening(true);
    let retained = false;
    const opened = await openNewChatDraft(
      {
        selection: { context: projectSlug, workspaceMode: 'worktree' },
        initialPrompt: request,
        fillOnlyIfEmpty: true,
        onDraftKept: () => {
          retained = true;
        },
      },
      () => showChatPageOrDock(() => navigationStore.setDockState(true)),
      undefined,
      () => alive.current && scope.isCurrent(),
    );
    setOpening(false);
    if (!alive.current || !scope.isCurrent()) return;
    if (retained || !opened)
      setNotice(
        retained
          ? 'Your existing draft was kept. Finish it before starting fresh.'
          : 'Couldn’t open a draft. Try again from a chat.',
      );
    else onClose();
  }

  const title = taskChoices[step].label;
  return (
    <Dialog
      title={title}
      closeLabel={`Close ${title}`}
      onClose={onClose}
      dismissible={!busy}
      panelClassName="build-guide-panel"
      size={step === 'refine' && pair.length ? 'lg' : 'sm'}
      footer={
        <>
          {record && record.length <= TASK_MEMORY_LIMITS.recordTextChars && (
            <Button
              size="sm"
              variant="ghost"
              disabled={blocked || saved === record}
              onClick={() => void remember()}
            >
              {direction ? 'Save design decision' : 'Save review reference'}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            disabled={blocked || !references.length || !!unavailable}
            onClick={() => {
              if (!scope?.isCurrent() || blocked || unavailable) return;
              if (fresh) void openAttempt(request);
              else onAdd(request);
            }}
          >
            {fresh ? 'Open new chat draft' : 'Add to draft'}
          </Button>
        </>
      }
    >
      <div className="build-guide" onChange={() => setNotice('')}>
        {query.isFetching ? (
          <SkeletonBlock label="Loading Task references" />
        ) : failed ? (
          <ErrorState
            variant="compact"
            title="Task references are unavailable"
            action={<Button onClick={() => void query.refetch()}>Retry</Button>}
          />
        ) : fresh ? (
          <>
            <p>
              {choices.size
                ? 'Choose what to bring to the new chat.'
                : 'No goal, checklist or memory entries yet.'}
            </p>
            {Array.from(choices, ([value, { kind, text, detail }]) => (
              <label key={value} className="build-guide__choice" title={detail}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={selected.includes(value)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? [...selected, value]
                        : selected.filter((row) => row !== value),
                    )
                  }
                />
                <span>{text}</span>
                <span className="build-guide__kind">{kind}</span>
              </label>
            ))}
          </>
        ) : step === 'refine' ? (
          <>
            {pairReady ? (
              <DisclosureToggle
                className="build-guide__change"
                expanded={editingPair}
                onToggle={() => setEditingPair(!editingPair)}
              >
                Change designs
              </DisclosureToggle>
            ) : (
              designs.length > 0 && <p>Choose up to two designs.</p>
            )}
            {!designs.length && (
              <p>Keep a visual reply in this Task to compare it here.</p>
            )}
            {showDesigns &&
              designs.map((output) => {
                const key = outputRef(output);
                const checked = compare.includes(key);
                return (
                  <label key={key} className="build-guide__choice">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy || (!checked && compare.length >= 2)}
                      onChange={() => {
                        setEditingPair(false);
                        setCompare(
                          checked
                            ? compare.filter((value) => value !== key)
                            : [...compare, key],
                        );
                        if (design === key) setDesign('');
                      }}
                    />
                    <span>{output.title}</span>
                    <span
                      className="build-guide__kind"
                      title={formatDateTime(output.createdAt)}
                    >
                      {relativeTimeFromIso(output.createdAt)}
                    </span>
                  </label>
                );
              })}
            <div className="build-guide__comparison">
              {pair.map(
                (output) =>
                  output.source.kind === 'html-reply' && (
                    <section key={output.id}>
                      <label className="build-guide__choice">
                        <input
                          type="radio"
                          name={`${id}-design`}
                          disabled={busy}
                          checked={design === outputRef(output)}
                          onChange={() => setDesign(outputRef(output))}
                        />
                        Use {output.title}
                      </label>
                      <PublishedHtmlReply
                        mode="board"
                        reference={output.source.reference}
                      />
                    </section>
                  ),
              )}
            </div>
          </>
        ) : !context ? (
          <p>The Task brief is unavailable.</p>
        ) : !criteria.length ? (
          <p>Add a checklist under “Done when” in the plan.</p>
        ) : (
          <div className="build-guide__fields">
            <Field label="Requirement" htmlFor={`${id}-criterion`}>
              <Select
                id={`${id}-criterion`}
                disabled={busy}
                value={criterion}
                onChange={(event) => {
                  setPlanDigest(context?.digest);
                  setCriterion(event.target.value);
                  setEvidence('');
                }}
              >
                <option value="">Choose a requirement</option>
                {criteria.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            </Field>
            {requirement && available.length > 0 && (
              <Field label="Output" htmlFor={`${id}-output`}>
                <Select
                  id={`${id}-output`}
                  disabled={busy}
                  value={evidence}
                  onChange={(event) => setEvidence(event.target.value)}
                >
                  <option value="">Optional evidence</option>
                  {available.map((item) => (
                    <option key={item.id} value={outputRef(item)}>
                      {item.title} · {formatDateTime(item.createdAt)}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {mapping && <p>Saving keeps the Task status unchanged.</p>}
          </div>
        )}
        {record.length > TASK_MEMORY_LIMITS.recordTextChars && (
          <p>This reference is too long to save.</p>
        )}
        {(unavailable || notice) && (
          <p role="status">{unavailable || notice}</p>
        )}
      </div>
    </Dialog>
  );
}
