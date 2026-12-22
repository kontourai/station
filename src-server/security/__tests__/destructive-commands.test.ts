import { describe, expect, test } from 'vitest';
import { destructiveCommandVerdict } from '../destructive-commands.js';
import rules from '../destructive-commands.json' with { type: 'json' };

const home = '/Users/me';
const verdict = (command: string | string[], cwd = '/Users/me/project') =>
  destructiveCommandVerdict({ command }, { home, cwd })?.action ?? 'pass';

describe('commands that wipe the root or home folder', () => {
  test.each([
    'rm -rf /',
    'rm -r -f //',
    'rm --recursive --force /',
    'rm --no-preserve-root -rf /',
    'rm -rf / --no-preserve-root',
    'rm -rf /*',
    'rm -rf ~',
    'rm -rf ~/',
    'rm -rf ~/{*,.*}',
    'rm -rf $HOME',
    'rm -rf "$HOME"/',
    'rm -rf "${HOME}"',
    'rm -rf ${HOME:?}/*',
    'rm -rf /Users/me/',
    'rm -rf /Users',
    "rm -rf '/'",
    'rm -rf ./x /',
    'rm -rf ../../me',
    '/bin/rm -rf /',
    '\\rm -rf /',
    'r\\\nm -rf /',
    'sudo rm -rf /',
    'sudo -nu root rm -rf /',
    'sudo --user root -- rm -rf /',
    'env FOO=1 rm -rf ~',
    "env -S 'rm -rf /'",
    'FOO=1 timeout 5 nice -n 5 rm -rf /',
    'ls; rm -rf /',
    'true && rm -rf ~ || x',
    'if true; then rm -rf /; fi',
    '(rm -rf /)',
    'echo $(rm -rf /)',
    'echo "`rm -rf ~`"',
    'cd / && rm -rf *',
    'cd ~ ; rm -rf .',
    'bash -c "rm -rf /"',
    "bash -lc 'cd / && rm -rf *'",
    'sh -c "sudo rm -rf \\"$HOME\\""',
    'eval "rm -rf ~"',
    'bash <<EOF\nrm -rf /\nEOF',
    'find / -delete',
    'find ~ -type f -delete',
    'find ~ -exec rm -rf {} +',
  ])('refuses %j', (command) => {
    expect(verdict(command)).toBe('refuse');
  });

  test('reads a relative target from the folder the command starts in', () => {
    expect(verdict('rm -rf *', home)).toBe('refuse');
    expect(verdict('rm -rf .', home)).toBe('refuse');
    expect(verdict('rm -rf *')).toBe('pass');
  });

  test('reads an argv', () => {
    expect(verdict(['rm', '-rf', '/'])).toBe('refuse');
    expect(verdict(['bash', '-lc', 'rm -rf /'])).toBe('refuse');
  });

  test.each([
    'rm -rf ./build',
    'rm -rf ~/project/tmp',
    'rm -rf $HOME/x',
    'rm -rf /tmp/*',
    'rm -rf ~/*.log',
    'rm -rf /Users/me2',
    'rm -rf $HOMEBREW/x',
    'rm -rf "$DIR"',
    'rm -rf build > /dev/null 2>&1',
    'rm -f /',
    "rm -rf '~'",
    "rm -rf '$HOME'",
    'echo rm -rf /',
    'echo "rm -rf /"',
    "git commit -m 'stop rm -rf /'",
    'grep -r "rm -rf ~" .',
    'cat > notes.md <<EOF\nrm -rf /\nEOF',
    '# rm -rf /',
    'sudo -l rm -rf /',
    'command -v rm -rf /',
    '(cd / && ls); rm -rf *',
    'find ~ -name "*.log" -delete',
    'find . -delete',
  ])('leaves %j alone', (command) => {
    expect(verdict(command)).toBe('pass');
  });

  test('reads a hostile or very long command in bounded time', () => {
    const started = Date.now();
    verdict('$('.repeat(20_000));
    verdict('"'.repeat(100_001));
    verdict('a '.repeat(200_000));
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('irreversible cloud deletes', () => {
  test.each([
    'aws s3 rb s3://b --force',
    'aws s3 rm s3://b --recursive',
    'aws --region us-east-1 ec2 terminate-instances --instance-ids i',
    'AWS_PROFILE=x aws cloudformation delete-stack --stack-name s',
    'gcloud beta projects delete p',
    'az group delete -n g --yes',
    'sudo terraform destroy -auto-approve',
    'terraform apply -destroy',
    'gsutil -m rm -r gs://b',
    'bash -c "az group delete -n g"',
  ])('asks about %j', (command) => {
    expect(verdict(command)).toBe('ask');
  });

  test.each([
    'aws s3 ls',
    'aws s3 rm s3://b/one-object',
    'aws ec2 terminate-instances --dry-run',
    'terraform plan -destroy',
    'echo terraform destroy',
  ])('leaves %j alone', (command) => {
    expect(verdict(command)).toBe('pass');
  });

  test('a wipe in the same command is refused, not asked about', () => {
    expect(verdict('terraform destroy; rm -rf /')).toBe('refuse');
  });

  test('every rule is reachable, and has its own id', () => {
    const ids = rules.cloud.rules.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of rules.cloud.rules)
      for (const verb of rule.verbs) {
        const only = 'onlyWith' in rule ? rule.onlyWith : undefined;
        const command = [rule.cli, ...rule.command, verb, ...(only ?? [])];
        expect(
          destructiveCommandVerdict({ command }, { home })?.ruleId,
          command.join(' '),
        ).toBe(rule.id);
      }
  });
});
