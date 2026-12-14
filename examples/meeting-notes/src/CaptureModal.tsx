import type { KnowledgeStoreRoot } from '@kontourai/station-contracts/knowledge-store';
import type { LayoutComponentProps } from '@kontourai/station-sdk';
import { useApiBase, useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { createKnowledgeRecord } from '@kontourai/station-sdk/client';
import { useMutation } from '@tanstack/react-query';
import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  buildCompiledRecordInput,
  buildRawRecordInput,
  type CompileResult,
  invokeCompileAgent,
} from './compile';
import { MeetingActions } from './MeetingActions';
import { MeetingAssistant } from './MeetingAssistant';
import { useMeetingPreferences } from './preferences';
import { RootPicker } from './RootPicker';
import { supportsSpeech } from './recording';
import { ErrorState } from './state';

interface Notice {
  kind: 'info' | 'error' | 'success';
  text: string;
}

interface CaptureRequest {
  rootId: string;
  transcript: string;
  revision: number;
  registrationId?: string;
  template?: string;
  compile?: boolean;
}

interface CompileRequest extends CaptureRequest {
  rawRecordId: string;
}

export function CaptureModal(_props: LayoutComponentProps) {
  const { apiBase } = useApiBase();
  if (!apiBase) {
    return (
      <ErrorState
        title="Station API is not available"
        description="This pane needs a live Station connection to save records."
      />
    );
  }

  return <CaptureDraft key={apiBase} apiBase={apiBase} />;
}

function CaptureDraft({ apiBase }: { apiBase: string }) {
  const previews = useFeaturePreviewsQuery(apiBase, {
    refetchInterval: 30_000,
  });
  const enabled = (id: string) =>
    !previews.isError &&
    previews.data?.some((item) => item.id === id && item.enabled);
  const { assistant, teamTemplate } = useMeetingPreferences();
  const [template, setTemplate] = useState('');
  const [custom, setCustom] = useState('');
  const instructions = assistant
    ? template === 'custom'
      ? custom.trim()
      : template === 'team'
        ? teamTemplate
        : template
    : '';
  const needsInstructions = assistant && !!template && !instructions;

  const [rootId, setRootId] = useState<string | null>(null);
  const [registrationId, setRegistrationId] = useState<string>();
  const [transcript, setTranscript] = useState('');
  const [rawRecordId, setRawRecordId] = useState<string | null>(null);
  const [compiledRecord, setCompiledRecord] = useState<{
    id: string;
    rawRecordId: string;
    result: CompileResult;
  } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const draftRevision = useRef(0);
  useEffect(
    () => () => {
      draftRevision.current += 1;
    },
    [],
  );

  const saveMutation = useMutation({
    retry: false,
    mutationFn: async (request: CaptureRequest) => {
      const input = {
        ...buildRawRecordInput(request.transcript),
        expectedRegistrationId: request.registrationId,
      };
      const record = await createKnowledgeRecord(
        apiBase,
        request.rootId,
        input,
      );
      return record.id;
    },
    onSuccess: (id, request) => {
      if (request.revision !== draftRevision.current) return;
      setRawRecordId(id);
      setCompiledRecord(null);
      setNotice({
        kind: 'success',
        text: `Saved raw transcript record ${id}.`,
      });
      if (request.compile && assistant)
        compileMutation.mutate({ ...request, rawRecordId: id });
    },
    onError: (error: unknown, request) => {
      if (request.revision !== draftRevision.current) return;
      setNotice({
        kind: 'error',
        text: `Could not save transcript: ${error instanceof Error ? error.message : String(error)}`,
      });
    },
  });

  const compileMutation = useMutation({
    retry: false,
    mutationFn: async (request: CompileRequest) => {
      const result = await invokeCompileAgent(
        request.transcript,
        request.template,
      );
      const input = {
        ...buildCompiledRecordInput(request.rawRecordId, result),
        expectedRegistrationId: request.registrationId,
      };
      const record = await createKnowledgeRecord(
        apiBase,
        request.rootId,
        input,
      );
      return { id: record.id, result };
    },
    onSuccess: ({ id, result }, request) => {
      if (request.revision !== draftRevision.current) return;
      setCompiledRecord({ id, result, rawRecordId: request.rawRecordId });
      setNotice({
        kind: 'success',
        text: `Compiled note ${id}, linked to raw transcript ${request.rawRecordId}.`,
      });
    },
    onError: (error: unknown, request) => {
      if (request.revision !== draftRevision.current) return;
      setNotice({
        kind: 'error',
        text: `Could not compile transcript: ${error instanceof Error ? error.message : String(error)}`,
      });
    },
  });

  const handleRootChange = useCallback(
    (newRootId: string, root: KnowledgeStoreRoot) => {
      setRegistrationId(
        'registrationId' in root && typeof root.registrationId === 'string'
          ? root.registrationId
          : undefined,
      );
      draftRevision.current += 1;
      setRootId(newRootId);
      setRawRecordId(null);
      setCompiledRecord(null);
      setNotice(null);
    },
    [],
  );

  const replaceTranscript = useCallback((text: string) => {
    draftRevision.current += 1;
    setTranscript(text);
    setRawRecordId(null);
    setCompiledRecord(null);
    setNotice(null);
  }, []);

  const uploadTranscript = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    const revision = ++draftRevision.current;
    setNotice(null);
    try {
      const text = await file.text();
      if (revision === draftRevision.current) {
        replaceTranscript(text);
        setNotice({
          kind: 'info',
          text: `Loaded “${file.name}”. Review the transcript before saving.`,
        });
      }
    } catch (error) {
      if (revision !== draftRevision.current) return;
      setNotice({
        kind: 'error',
        text: `Could not read transcript: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  return (
    <div className="mn-shell" data-testid="mn-capture-pane">
      <div className="mn-toolbar">
        <RootPicker value={rootId} onChange={handleRootChange} />
      </div>

      {assistant &&
        (!supportsSpeech ? (
          <p>Update Station for audio recording and transcription.</p>
        ) : enabled('local-speech') ? (
          <MeetingAssistant
            apiBase={apiBase}
            prepareAutomaticSave={
              rootId &&
              registrationId &&
              !transcript &&
              !needsInstructions &&
              !saveMutation.isPending &&
              !compileMutation.isPending
                ? () => {
                    const revision = draftRevision.current;
                    return (text: string) => {
                      if (draftRevision.current !== revision) return false;
                      replaceTranscript(text);
                      saveMutation.mutate({
                        rootId,
                        registrationId,
                        transcript: text,
                        revision: draftRevision.current,
                        compile: true,
                        template: instructions,
                      });
                      return true;
                    };
                  }
                : undefined
            }
            onAppend={(text) =>
              replaceTranscript(transcript ? `${transcript}\n\n${text}` : text)
            }
          />
        ) : (
          <p>
            Enable Local speech in Settings → Advanced → Feature previews to
            record or import audio.
          </p>
        ))}

      <label className="mn-field" htmlFor="mn-transcript">
        <span className="mn-field__label">Transcript</span>
        <textarea
          id="mn-transcript"
          data-testid="mn-transcript"
          className="mn-textarea"
          rows={12}
          placeholder="Paste a meeting transcript, or upload one below…"
          value={transcript}
          onChange={(event) => replaceTranscript(event.target.value)}
        />
      </label>
      <input
        type="file"
        accept=".txt,text/plain"
        aria-label="Upload transcript"
        data-testid="mn-transcript-upload"
        className="mn-file-input"
        onChange={uploadTranscript}
      />

      {assistant && (
        <>
          <label className="mn-field">
            Summary template
            <select
              className="mn-select"
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
            >
              <option value="">General meeting</option>
              <option value="Summarize customer needs, objections, commitments and next steps.">
                Sales call
              </option>
              <option value="Summarize technical decisions, blockers, trade-offs and owners.">
                Engineering sync
              </option>
              {teamTemplate && <option value="team">Team template</option>}
              <option value="custom">Custom</option>
            </select>
          </label>
          {template === 'team' && (
            <small>
              {teamTemplate ||
                'The team template was removed. Select another template.'}
            </small>
          )}
          {template === 'custom' && (
            <label className="mn-field">
              Summary instructions
              <input
                className="mn-select"
                maxLength={1200}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
            </label>
          )}
          <small>
            Compile sends the transcript to the configured model. Each run saves
            a new linked note.
          </small>
        </>
      )}
      <div className="mn-actions">
        {assistant && !rawRecordId && (
          <button
            type="button"
            className="button button--primary"
            disabled={
              !rootId ||
              !transcript.trim() ||
              saveMutation.isPending ||
              compileMutation.isPending ||
              needsInstructions
            }
            onClick={() => {
              if (rootId)
                saveMutation.mutate({
                  registrationId,
                  rootId,
                  transcript: transcript.trim(),
                  revision: draftRevision.current,
                  compile: true,
                  template: instructions,
                });
            }}
          >
            Save and compile
          </button>
        )}

        <button
          type="button"
          className="button button--secondary"
          data-testid="mn-save-transcript"
          disabled={!rootId || !transcript.trim() || saveMutation.isPending}
          onClick={() => {
            if (rootId)
              saveMutation.mutate({
                registrationId,
                rootId,
                transcript: transcript.trim(),
                revision: draftRevision.current,
              });
          }}
        >
          {saveMutation.isPending ? 'Saving…' : 'Save transcript'}
        </button>
        <button
          type="button"
          className="button button--primary"
          data-testid="mn-compile"
          disabled={
            !rawRecordId || compileMutation.isPending || needsInstructions
          }
          onClick={() => {
            if (rootId && rawRecordId)
              compileMutation.mutate({
                registrationId,
                rootId,
                rawRecordId,
                template: instructions,
                transcript: transcript.trim(),
                revision: draftRevision.current,
              });
          }}
        >
          {compileMutation.isPending ? 'Compiling…' : 'Compile'}
        </button>
      </div>

      {notice && (
        <div
          className={`mn-notice mn-notice-${notice.kind}`}
          data-testid="mn-notice"
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.text}
        </div>
      )}

      {rawRecordId && (
        <p className="mn-record-link" data-testid="mn-raw-record">
          Raw transcript record: <code>{rawRecordId}</code>
        </p>
      )}
      {assistant && compiledRecord && (
        <article className="mn-review">
          <strong>{compiledRecord.result.title}</strong>
          <p>{compiledRecord.result.summary}</p>
          <small>
            Generated note. Check decisions, owners and dates against the
            transcript.
          </small>
          <MeetingActions
            key={compiledRecord.id}
            items={compiledRecord.result.actionItems}
          />
        </article>
      )}
      {compiledRecord && (
        <p className="mn-record-link" data-testid="mn-compiled-record">
          Compiled note record: <code>{compiledRecord.id}</code> — links to{' '}
          <code>{compiledRecord.rawRecordId}</code> (<code>kind: "source"</code>
          )
        </p>
      )}
    </div>
  );
}

export default CaptureModal;
