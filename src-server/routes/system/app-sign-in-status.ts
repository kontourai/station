import type {
  AppSignInWait,
  AuthStatus,
} from '@kontourai/station-contracts/auth';
import type { IAuthProvider } from '../../providers/provider-interfaces.js';

/** A page asks for this first, so it is told at once that nobody knows yet. */
const ANSWER_WITHIN_MS = 1_000;
const TRY_MS = 10_000;

/**
 * What an installed App says about the sign-in it shows, without waiting long
 * for it. Until it has answered nothing is claimed: not the last answer, not
 * "signed in" and no person. Nothing is granted by it either way; who may see
 * what is decided by Station's own access.
 */
export class AppSignInStatus {
  private asked:
    | { app: IAuthProvider; answer: Promise<AuthStatus | undefined> }
    | undefined;
  /** The App that let a whole try pass, or failed. */
  private silent: IAuthProvider | undefined;

  async read(
    app: IAuthProvider,
    name: () => string,
  ): Promise<AuthStatus | AppSignInWait> {
    const answer = await soon(this.ask(app), ANSWER_WITHIN_MS);
    return (
      answer ?? {
        provider: name(),
        status: this.silent === app ? 'no-answer' : 'checking',
        expiresAt: null,
        message: '',
      }
    );
  }

  /** One try at a time; whoever asks meanwhile joins it. */
  private ask(app: IAuthProvider): Promise<AuthStatus | undefined> {
    if (this.asked?.app === app) return this.asked.answer;
    const asked = {
      app,
      answer: soon(
        // An App that throws at once has not answered either.
        Promise.resolve()
          .then(() => app.getStatus())
          .catch(() => undefined),
        TRY_MS,
      ).then((answer) => {
        if (this.asked === asked) {
          this.asked = undefined;
          this.silent = answer ? undefined : app;
        }
        return answer;
      }),
    };
    this.asked = asked;
    return asked.answer;
  }
}

async function soon<T>(
  answer: Promise<T | undefined>,
  withinMs: number,
): Promise<T | undefined> {
  let limit: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<undefined>((late) => {
        limit = setTimeout(late, withinMs, undefined);
      }),
    ]);
  } finally {
    clearTimeout(limit);
  }
}
