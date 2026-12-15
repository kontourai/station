import { createHash } from 'node:crypto';
import type {
  PeerEnrollment,
  PeerEnrollmentInput,
} from '@kontourai/station-contracts/environment-security';
import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import { requestMayBeAnAgent } from '../../security/coding-authority.js';
import {
  browserVisibleHost,
  getRuntimeAuthenticatedRequestPrincipal,
} from '../../security/runtime-request-security.js';
import {
  type ConsentChannelService,
  TASK_REVIEW_COOKIE,
} from '../../services/consent/consent-channel.js';
import { CONSENT_TRANSACTION_TTL_MS } from '../../services/consent/consent-transactions.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { PeerCredentialMutationAuthorizationError } from '../../services/peers/peer-credential-store.js';
import {
  normalizePeerEnrollmentInput,
  type PeerEnrollmentService,
} from '../../services/peers/peer-enrollment-service.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { nativeHostConsentAuthority } from '../consent/consent-native-routes.js';

interface Review {
  ownerKey: string;
  view: PeerEnrollment & {
    ownerReview: NonNullable<PeerEnrollment['ownerReview']>;
  };
  committing?: boolean;
  handedOff?: boolean;
  cancelled?: boolean;
}

/** A home mint can ask. Only a separate, transaction-bound decision may start the exchange. */
export class PeerEnrollmentReview {
  readonly #reviews = new Map<string, Review>();

  constructor(
    readonly preview: FeaturePreviewSelector,
    private readonly channel: ConsentChannelService,
    private readonly security: Pick<
      EnvironmentSecurityService,
      'credentialMintKind' | 'getPublicHandshake'
    >,
    private readonly senderName: string,
  ) {}

  ownerKey(request: Request): string | undefined {
    const principal = getRuntimeAuthenticatedRequestPrincipal(request);
    if (
      !this.preview.select({ enabled: () => true, disabled: () => false }) ||
      requestMayBeAnAgent(request) ||
      principal?.kind !== 'credential' ||
      principal.authority !== 'device-credential' ||
      principal.deviceKind !== 'device' ||
      !principal.deviceId ||
      principal.locality !== 'home-possession' ||
      (principal.mintKind !== 'ui-bootstrap' &&
        nativeHostConsentAuthority(request, this.channel) === null) ||
      !principal.mintKind ||
      this.security.credentialMintKind(principal.credential) !==
        principal.mintKind
    )
      return undefined;
    return createHash('sha256')
      .update(
        JSON.stringify([
          principal.deviceId,
          principal.mintKind,
          principal.credential,
        ]),
      )
      .digest('base64url');
  }

  private reviewUrl(c: Context, id: string) {
    if (nativeHostConsentAuthority(c.req.raw, this.channel)) return null;
    const host = browserVisibleHost({
      environment: c.env,
      header: (name) => c.req.header(name),
    });
    const url = this.channel.reviewUrlFor(host, id);
    if (url && host) {
      const review = new URL(url);
      const app = new URL(`${review.protocol}//${host}`);
      if (
        review.hostname === app.hostname &&
        review.origin !== app.origin &&
        (review.protocol === 'https:' ||
          ['localhost', '127.0.0.1', '[::1]'].includes(review.hostname))
      )
        return url;
    }
    throw new Error(
      'Open the sending Station in its desktop app or local browser to review task access.',
    );
  }

  available(c: Context) {
    try {
      this.reviewUrl(c, 'eligibility');
      return true;
    } catch {
      return false;
    }
  }

  /** Completed reviews hand over to the durable journal. A cancelled review can never commit. */
  pending(
    id: string,
    ownerKey: string,
    cancel = false,
  ): PeerEnrollment | undefined {
    const review = this.#reviews.get(id);
    if (!review) return undefined;
    if (review.ownerKey !== ownerKey)
      throw new PeerCredentialMutationAuthorizationError();
    if (review.handedOff) return undefined;
    if (cancel && review.committing)
      throw new Error(
        'The Station is sending the request. Check its status before cancelling.',
      );
    const transaction = this.channel.store.get(
      this.channel.tenantId,
      review.view.ownerReview.id,
    );
    if (cancel) review.cancelled = true;
    if (transaction?.status === 'pending' && !review.cancelled)
      return review.view;
    const { ownerReview: _, ...view } = review.view;
    if (review.cancelled || transaction?.status === 'denied')
      return { ...view, status: 'cancelled' };
    return { ...view, status: 'expired' };
  }

  async start(
    c: Context,
    submitted: PeerEnrollmentInput,
    ownerKey: string,
    authorize: () => boolean,
    enrollments: PeerEnrollmentService,
  ): Promise<PeerEnrollment> {
    const input = normalizePeerEnrollmentInput(submitted);
    const { store, tenantId } = this.channel;
    const sender = (await this.security.getPublicHandshake()).environmentId;
    if (!authorize()) throw new PeerCredentialMutationAuthorizationError();
    if (sender === input.environmentId)
      throw new Error('Choose a different Station to receive tasks.');
    const previous = this.#reviews.get(input.id);
    if (previous) {
      if (previous.ownerKey !== ownerKey)
        throw new PeerCredentialMutationAuthorizationError();
      if (
        previous.view.apiBase !== input.apiBase ||
        previous.view.environmentId !== input.environmentId ||
        previous.view.label !== (input.label ?? null)
      )
        throw new Error('Enrollment id belongs to another intent');
      const pending = this.pending(input.id, ownerKey);
      if (!pending) return enrollments.get(input.id, authorize, ownerKey);
      return this.present(c, pending);
    }
    for (const [id, review] of this.#reviews)
      if (
        !review.committing &&
        review.view.expiresAt + CONSENT_TRANSACTION_TTL_MS < Date.now()
      )
        this.#reviews.delete(id);
    if (this.#reviews.size >= 128)
      throw new Error('Too many recent requests. Try again later.');
    if (!this.available(c))
      throw new Error(
        'Open the sending Station on its own computer to review access.',
      );
    const target = {
      kind: 'task-connection-add',
      subject: input.environmentId,
      fingerprint: JSON.stringify([sender, ownerKey, input, 'delegation']),
    };
    const current = () =>
      this.#reviews.get(input.id) === review &&
      !review.cancelled &&
      authorize();
    const result = store.create({
      tenantId,
      target,
      decisionPolicy:
        nativeHostConsentAuthority(c.req.raw, this.channel)?.via ??
        'requester-session',
      requester: { kind: 'local-device', id: ownerKey },
      rateKey: ownerKey,
      description: {
        title: 'Connect another Station for tasks?',
        summary: `${this.senderName} will ask ${input.label || input.apiBase} to receive tasks.`,
        items: [
          { label: 'Sending Station', detail: sender },
          { label: 'Receiving Station', detail: input.environmentId },
          { label: 'Address', detail: input.apiBase },
        ],
        warning:
          'The receiving Station must approve. This saves a reusable task connection. Each Project keeps its own permissions.',
        approveLabel: 'Request task access',
        denyLabel: 'Cancel',
      },
      revalidateTarget: async () =>
        (await this.security.getPublicHandshake()).environmentId === sender &&
        current()
          ? target
          : null,
      commitApproval: async () => {
        review.committing = true;
        try {
          await enrollments.start(input, current, ownerKey);
          review.handedOff = true;
        } finally {
          review.committing = false;
        }
      },
    });
    if (!result.ok)
      throw new Error('Too many recent requests. Try again later.');
    const { id, expiresAt } = result.transaction;
    const review: Review = {
      ownerKey,
      view: {
        ...input,
        label: input.label ?? null,
        status: 'awaiting-owner',
        expiresAt,
        ownerReview: { id, reviewUrl: this.reviewUrl(c, id) },
      },
    };
    this.#reviews.set(input.id, review);
    return this.present(c, review.view);
  }

  private present(c: Context, view: PeerEnrollment) {
    if (view.ownerReview?.reviewUrl) {
      const secret = this.channel.store.decisionSessionSecretFor(
        this.channel.tenantId,
        view.ownerReview.id,
      );
      if (!secret) throw new Error('This review expired. Start a new request.');
      setCookie(c, TASK_REVIEW_COOKIE, secret, {
        httpOnly: true,
        // Keep concurrent setup tabs independent, including their decision POSTs.
        path: new URL(view.ownerReview.reviewUrl).pathname,
        sameSite: 'Strict',
        secure: view.ownerReview.reviewUrl.startsWith('https:'),
        maxAge: Math.ceil(CONSENT_TRANSACTION_TTL_MS / 1000),
      });
    }
    return view;
  }
}
