/** A page asks for this first, so it is told at once what nobody knows yet. */
const ANSWER_WITHIN_MS = 1_000;
const TRY_MS = 10_000;

/**
 * One question to an installed App that answers in Station's place. Nobody
 * waits longer than a second for it, there is one try at a time, and whoever
 * asks meanwhile joins it. An App that fails has not answered.
 */
export class AppQuestion<App extends object, Answer> {
  private asked: { app: App; answer: Promise<Answer | undefined> } | undefined;
  private silent: App | undefined;

  constructor(
    private readonly put: (app: App) => Promise<Answer>,
    private readonly failed: (error: unknown) => void = () => undefined,
  ) {}

  /** Undefined while it has not answered; the try goes on. */
  read(app: App): Promise<Answer | undefined> {
    return soon(this.ask(app), ANSWER_WITHIN_MS);
  }

  /** It let a whole try pass, or failed, since it last answered. */
  isSilent(app: App): boolean {
    return this.silent === app;
  }

  ask(app: App): Promise<Answer | undefined> {
    if (this.asked?.app === app) return this.asked.answer;
    const asked = {
      app,
      answer: soon(
        // An App that throws at once has not answered either.
        Promise.resolve()
          .then(() => this.put(app))
          .catch((error: unknown) => {
            this.failed(error);
            return undefined;
          }),
        TRY_MS,
      ).then((answer) => {
        if (this.asked === asked) {
          this.asked = undefined;
          this.silent = answer === undefined ? app : undefined;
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
