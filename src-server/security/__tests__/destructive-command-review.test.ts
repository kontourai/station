/**
 * The review's lists for #256, as given: what a launcher, `find`, `xargs` or
 * an option value once hid, and what must still run untouched. Strings only;
 * nothing here is executed.
 */
import { describe, expect, test } from 'vitest';
import { destructiveCommandVerdict } from '../destructive-commands.js';

const verdict = (command: string) =>
  destructiveCommandVerdict(
    { command },
    { home: '/Users/x', cwd: '/Users/x/project' },
  )?.action ?? 'pass';

const REFUSED = [
  // A launcher that changes folder.
  'env -C / rm -rf .',
  'env --chdir=/ rm -rf .',
  'env --chdir / rm -rf .',
  'env -iC/ rm -rf .',
  'sudo -D / rm -rf .',
  'sudo --chdir=~ rm -rf *',
  'env -C / sh -c "rm -rf ."',
  // `find` and `xargs`.
  'find ~ -name "*" -delete',
  'find ~ -exec sh -c "rm -rf {}" \\;',
  "find ~ -type f -exec sh -c 'rm {}' \\;",
  'find / -print0 | xargs -0 rm -rf',
  'find ~ | xargs -I{} rm -rf {}',
  'find ~ -type f | xargs -n 10 rm',
  'xargs rm -rf <<< "/"',
  'echo / | xargs rm -rf',
  'echo "rm -rf /" | sh',
  // Other launchers and forms.
  'gtimeout 5 rm -rf ~',
  'grm -rf /',
  'coproc rm -rf ~',
  'coproc JOB { rm -rf ~; }',
  'arch -arm64 rm -rf ~',
  'arch -arch arm64 rm -rf ~',
  'function f { rm -rf ~; }; f',
  'f() { rm -rf ~; }; f',
  // Variables the command sets itself.
  'for d in ~; do rm -rf $d; done',
  'for d in ./a "$HOME"; do rm -rf "$d"; done',
  'D=/; rm -rf "$D"',
  // Quoted `xargs` replacements.
  'find ~ | xargs -I {} rm -rf "{}"',
  "find ~ | xargs -I '{}' rm -rf {}",
  'find ~ | xargs -I{} rm -rf "{}"',
  'find ~ -print0 | xargs -0I {} rm -rf "{}"',
  // Declared variables, `printf`, and `find` with no folder.
  'export D=/; rm -rf "$D"',
  'f() { local D=/; rm -rf "$D"; }; f',
  "printf '%s\\n' 'rm -rf /' | sh",
  "printf 'cd /\\nrm -rf .\\n' | sh",
  'printf %s / | xargs rm -rf',
  'cd ~ && find -delete',
  'find ~ -type d,f -delete',
];
const ASKED = [
  'pulumi down',
  'pulumi -s prod down --yes',
  'terraform apply -destroy=true',
  'aws s3 rm s3://b/ --recursive=true',
  'aws s3api delete-bucket --bucket help',
  'aws --cli-input-json f ec2 terminate-instances',
  'aws ec2 --cli-input-json f terminate-instances',
  'terragrunt destroy',
  'terragrunt run-all destroy',
  'terragrunt run --all destroy',
  'terragrunt run-all apply -destroy',
  'terragrunt run apply -destroy',
  'pulumi --yes destroy',
];
const UNTOUCHED = [
  'rm -rf ./build',
  'rm -rf ~/project/tmp',
  'cd build && rm -rf *',
  'env -C build rm -rf .',
  'sudo -D /tmp/x rm -rf .',
  'find . -name "*.tmp" -delete',
  'find ~ -name "*.pyc" -delete',
  'find ~ -name "*.pyc" -exec sh -c "rm {}" \\;',
  'find ~ -name "*.pyc" -print0 | xargs -0 rm -rf',
  'find ~/project -delete',
  'find . | xargs rm -rf',
  'find ~ | xargs grep rm',
  'echo "rm -rf /"',
  'echo "rm -rf /" | grep rm',
  "git commit -m 'rm -rf ~'",
  'cat <<EOF\nnever run rm -rf /\nrm -rf /\nEOF',
  'rm -rf "$HOME/.cache/x"',
  'for d in a b; do rm -rf $d; done',
  'D=./build; rm -rf "$D"',
  'HOME=/tmp/x; rm -rf $HOME',
  'arch -arm64 rm -rf ./build',
  'terraform plan -destroy',
  'terraform apply -destroy=false',
  'terraform destroy -help',
  'aws s3 rb help',
  'aws ec2 describe-instances --filters terminate-instances',
  'pulumi up',
  'pulumi --config-file destroy preview',
  'terragrunt run-all apply',
  'find ~ -maxdepth 1 -type l -delete',
  'cd build && find -delete',
  "printf '%s\\n' 'rm -rf ./build' | sh",
  // The shell expands $D before this assignment takes effect.
  'D=/ rm -rf "$D"',
  'kubectl delete namespace prod',
  'doctl compute droplet delete x',
];

describe('the review lists', () => {
  test.each(REFUSED)('refuses %j', (command) => {
    expect(verdict(command)).toBe('refuse');
  });
  test.each(ASKED)('asks about %j', (command) => {
    expect(verdict(command)).toBe('ask');
  });
  test.each(UNTOUCHED)('leaves %j untouched', (command) => {
    expect(verdict(command)).toBe('pass');
  });
});
