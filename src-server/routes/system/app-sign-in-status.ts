import type {
  AppSignInWait,
  AuthStatus,
} from '@kontourai/station-contracts/auth';
import type { IAuthProvider } from '../../providers/provider-interfaces.js';
import { AppQuestion } from './app-question.js';

/**
 * What an installed App says about the sign-in it shows. Until it has answered
 * nothing is claimed: not the last answer, not "signed in" and no person.
 * Nothing is granted by it either way; who may see what is decided by
 * Station's own access.
 */
export class AppSignInStatus {
  private readonly question = new AppQuestion((app: IAuthProvider) =>
    app.getStatus(),
  );

  async read(
    app: IAuthProvider,
    name: () => string,
  ): Promise<AuthStatus | AppSignInWait> {
    return (
      (await this.question.read(app)) ?? {
        provider: name(),
        status: this.question.isSilent(app) ? 'no-answer' : 'checking',
        expiresAt: null,
        message: '',
      }
    );
  }
}
