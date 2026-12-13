import type { AuthorityObservationGrant } from '@kontourai/station-contracts/authority-observation';
import type { ChildWorkInstruction } from '@kontourai/station-contracts/child-work';
import type { ClientOriginSurface } from '@kontourai/station-contracts/client-origin';
import type { ChatMessage } from '../../types';
import { clientOriginSurfaceLabel } from '../../utils/clientOrigin';
import type { MessageDeliveryState } from '../../utils/messageDeliveryState';
import type { DeliveryPort } from '../conversation/DeliveryPort';

/**
 * The instructions Station sent to a running subagent, drawn in that
 * subagent's transcript as the operator's own messages. The instruction panel
 * owns the reads, the send and the saved instruction; the transcript only
 * places and draws what the panel publishes.
 */
export interface ChildTranscriptInstruction {
  clientInputId: string;
  text: string;
  /** Names of the attached images. */
  images: readonly string[];
  /** When Station recorded it; absent while this device is still sending it. */
  createdAt?: string;
  /** Sender and source, only where they are not this viewer on this app. */
  attribution?: string;
  delivery: { state: MessageDeliveryState; port: DeliveryPort };
  /**
   * The engine may have written it into its transcript as a prompt. A refused
   * instruction never reached the engine, so no prompt there can be it.
   */
  reachedEngine: boolean;
}

export interface ChildTranscriptInstructions {
  /** In the order Station recorded them; one being sent comes last. */
  entries: readonly ChildTranscriptInstruction[];
  /** Station holds later instructions this view has not read yet. */
  later?: { loading: boolean; load: () => void };
}

/** What a recorded instruction's delivery reads as on its message. */
export function recordedInstructionState(
  delivery: ChildWorkInstruction['delivery'],
): MessageDeliveryState {
  return delivery === 'delivered'
    ? 'delivered'
    : delivery === 'refused'
      ? 'not-sent'
      : 'unconfirmed';
}

/** Who is reading, as far as this app can prove it. */
export interface InstructionViewer {
  principalId?: string;
  grant?: AuthorityObservationGrant;
  surface: ClientOriginSurface;
}

const ACTOR_LABELS = {
  device: 'a paired device',
  operator: 'the operator',
  internal: 'Station',
} as const;

/**
 * Sender and source of an instruction, each only where it differs from the
 * viewer. A viewer this app cannot identify (another Station's reader) sees
 * the recorded sender. A missing record claims nothing.
 */
export function instructionAttribution(
  entry: Pick<ChildWorkInstruction, 'principal' | 'clientOrigin'>,
  viewer: InstructionViewer | null,
): string | undefined {
  const sender =
    entry.principal &&
    (!viewer?.principalId || entry.principal.id !== viewer.principalId)
      ? entry.principal.display
      : undefined;
  const origin = entry.clientOrigin;
  const actor = origin?.actor;
  const grant = viewer?.grant;
  const otherActor =
    actor && actor.kind !== 'unknown'
      ? grant &&
        (actor.kind === 'device'
          ? grant.kind === 'device' && grant.deviceId === actor.deviceId
          : actor.kind === grant.kind)
        ? undefined
        : ACTOR_LABELS[actor.kind]
      : undefined;
  const surface = clientOriginSurfaceLabel(origin);
  const otherSurface =
    !!surface &&
    (!!otherActor || !viewer || origin?.reported.surface !== viewer.surface);
  const source = [
    sender ? undefined : otherActor,
    otherSurface ? surface : undefined,
  ]
    .filter(Boolean)
    .join(' on ');
  if (sender && source) return `Sent by ${sender} from ${source}`;
  if (sender) return `Sent by ${sender}`;
  return source ? `Sent from ${source}` : undefined;
}

/** A transcript row's text where the engine reader cut it. */
export const TRANSCRIPT_TEXT_CUT =
  '\n\n[Text truncated by the engine transcript reader]';

function samePrompt(message: ChatMessage, text: string): boolean {
  const wanted = text.trim();
  if (!wanted) return false;
  const content = message.content;
  if (content.endsWith(TRANSCRIPT_TEXT_CUT)) {
    const kept = content.slice(0, -TRANSCRIPT_TEXT_CUT.length).trim();
    return kept.length > 0 && wanted.startsWith(kept);
  }
  return content.trim() === wanted;
}

function recordedTime(entry: ChildTranscriptInstruction): number {
  if (entry.createdAt === undefined) return Number.POSITIVE_INFINITY;
  const time = Date.parse(entry.createdAt);
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/** One instruction as the operator's message in the transcript. */
export function instructionMessage(
  entry: ChildTranscriptInstruction,
): ChatMessage {
  const parts: NonNullable<ChatMessage['contentParts']> = [
    ...(entry.text ? [{ type: 'text', content: entry.text }] : []),
    ...entry.images.map((name) => ({ type: 'file', name })),
    ...(entry.attribution
      ? [{ type: 'notice', content: entry.attribution }]
      : []),
  ];
  return {
    id: `child-instruction:${entry.clientInputId}`,
    clientId: entry.clientInputId,
    role: 'user',
    content: entry.text,
    steer: true,
    ...(entry.images.length || entry.attribution
      ? { contentParts: parts }
      : {}),
  };
}

/**
 * The transcript with each instruction at the point it was sent.
 *
 * Engine transcripts carry no times, so a prompt the engine recorded is the
 * only position this view can prove. Taken in recorded order, each
 * instruction that reached the engine claims the first later prompt with its
 * text, and is drawn there once, in place of the engine's copy. An
 * instruction with no such prompt goes just before the next one that has
 * one, or after the last message: the engine has not recorded it in what is
 * on screen. A transcript read from its first message starts with the
 * subagent's task, which is never an instruction.
 */
export function withChildInstructions(
  messages: readonly ChatMessage[],
  instructions: readonly ChildTranscriptInstruction[],
  { fromStart }: { fromStart: boolean },
): ChatMessage[] {
  if (instructions.length === 0) return [...messages];
  const ordered = instructions
    .map((entry, index) => ({ entry, index, time: recordedTime(entry) }))
    .sort((a, b) => a.time - b.time || a.index - b.index)
    .map(({ entry }) => entry);
  const prompts = messages.flatMap((message, index) =>
    message.role === 'user' && !message.clientId ? [index] : [],
  );
  const task = fromStart ? prompts[0] : undefined;
  const claimed = new Map<number, ChildTranscriptInstruction>();
  const before = new Map<number, ChildTranscriptInstruction[]>();
  let unplaced: ChildTranscriptInstruction[] = [];
  let cursor = -1;
  for (const entry of ordered) {
    const at = entry.reachedEngine
      ? prompts.find(
          (index) =>
            index > cursor &&
            index !== task &&
            samePrompt(messages[index], entry.text),
        )
      : undefined;
    if (at === undefined) {
      unplaced.push(entry);
      continue;
    }
    claimed.set(at, entry);
    if (unplaced.length) before.set(at, unplaced);
    unplaced = [];
    cursor = at;
  }
  const rows: ChatMessage[] = [];
  messages.forEach((message, index) => {
    for (const entry of before.get(index) ?? [])
      rows.push(instructionMessage(entry));
    const own = claimed.get(index);
    rows.push(own ? instructionMessage(own) : message);
  });
  for (const entry of unplaced) rows.push(instructionMessage(entry));
  return rows;
}
