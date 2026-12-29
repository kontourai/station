import type { PrincipalRef } from '@kontourai/station-contracts/principal';

/** A signed-in person or device, from the sign-in and never from a request's text. */
export type ChangePerson = Pick<PrincipalRef, 'id'> & {
  /** What they were called then. Left out when they chose no name. */
  readonly name?: string;
  /** For a device without a person of its own: who asked for its pairing. */
  readonly askedForBy?: string;
  /** The device they used. Station has tied it to them. */
  readonly device?: string;
};

/** Who made a change. The server fills it in; a caller cannot claim it. */
export type ChangeAuthor =
  | {
      readonly kind: 'person';
      readonly person: ChangePerson;
      /**
       * The paired device the request came from, by its own ID. It says nothing
       * about whose device it is: a guest can sign in on somebody else's.
       * Empty at the computer Station runs on.
       */
      readonly cameFrom?: string;
    }
  | {
      readonly kind: 'agent';
      readonly agent?: string;
      readonly name?: string;
      readonly sessionId: string;
      readonly turnId?: string;
      /** Its credential could have been copied, so the Session is not certain. */
      readonly unverified?: true;
      readonly owner?: ChangePerson;
      /**
       * The person this Session acts for. It answers for the Session, not for
       * the one message, so it is not "asked by".
       */
      readonly actingFor?: ChangePerson;
    }
  | {
      readonly kind: 'automation';
      readonly automation: string;
      readonly name?: string;
      /** Who set it up. */
      readonly owner?: ChangePerson;
    }
  | {
      /** Station itself, and why. */
      readonly kind: 'station';
      readonly reason:
        | 'expired_start'
        | 'failed_start'
        | 'pull_request_watch'
        | 'pull_requests_merged'
        | 'factory_run'
        | 'backup';
    }
  /** Station cannot know. Never for a caller that forgot to say. */
  | { readonly kind: 'not_recorded'; readonly reason: string };

/** An automation, by its rule. */
export const automationAuthor = (run: {
  readonly ruleId: string;
}): ChangeAuthor => ({ kind: 'automation', automation: `rule:${run.ruleId}` });
