import { TerminalTickets } from '../services/terminal/terminal-tickets.js';

/** What a voice connection may do, decided by the request it was asked with. */
export interface VoiceAdmission {
  /**
   * The person whose Station tools the session uses. Absent on a hosted
   * Station: speech, with no Station tools.
   */
  readonly principalId?: string;
  /** RD-1: asked from a device without owner standing. */
  readonly narrowed: boolean;
  /**
   * Whether that request would still be answered: its access hasn't ended and
   * the same person is at the device. Asked on every message.
   */
  current(): boolean | Promise<boolean>;
}

/**
 * Single-use tickets for the voice connection, which has a port of its own and
 * so passes none of the checks an HTTP request does. `POST /api/voice/sessions`
 * passes them all and hands one out; the connection presents it and needs no
 * answer of its own to who is asking.
 */
export class VoiceTickets extends TerminalTickets<VoiceAdmission> {}
