import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

async function hasContent(file: string): Promise<boolean> {
  try {
    const found = await stat(file);
    return found.isFile() && found.size > 0;
  } catch {
    return false;
  }
}

async function hasSavedSignIn(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder)).some((name) => name.endsWith('.json'));
  } catch {
    return false;
  }
}

/**
 * Whether this computer has AWS credentials to offer Amazon Bedrock with: set
 * for Station's process, saved in the AWS files, or left by a sign-in with the
 * AWS tools. It only looks whether something is there. It opens no file, runs
 * no program and asks no other computer, so it may run unasked; whether the
 * credentials work shows once somebody adds the connection.
 */
export async function hasLocalAwsCredentials(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<boolean> {
  if (
    (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) ||
    env.AWS_PROFILE ||
    env.AWS_WEB_IDENTITY_TOKEN_FILE ||
    env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI ||
    env.AWS_CONTAINER_CREDENTIALS_FULL_URI
  )
    return true;
  const found = await Promise.all([
    hasContent(
      env.AWS_SHARED_CREDENTIALS_FILE || join(home, '.aws', 'credentials'),
    ),
    // `aws sso login` and `aws login`
    hasSavedSignIn(join(home, '.aws', 'sso', 'cache')),
    hasSavedSignIn(join(home, '.aws', 'login', 'cache')),
  ]);
  return found.includes(true);
}
