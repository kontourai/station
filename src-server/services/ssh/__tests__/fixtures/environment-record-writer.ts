/** Replaces a home's identity record again and again, as the command line does. */
import { EnvironmentSecurityService } from '../../environment-security-service.js';

const [homeDir, count] = process.argv.slice(2);
const service = new EnvironmentSecurityService({ homeDir: homeDir! });
for (let index = 0; index < Number(count); index += 1)
  await service.rotateCredential();
