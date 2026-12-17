/** Entry: the `email-blast` CLI (bundled to dist/cli.cjs, run with plain node or ELECTRON_RUN_AS_NODE=1). */
import { runCli } from './cli-main.ts';

function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => (data += d));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

let stdin: Promise<string> | null = null;

runCli(process.argv.slice(2), {
  out: (s) => process.stdout.write(`${s}\n`),
  err: (s) => process.stderr.write(`${s}\n`),
  stdin: () => (stdin ??= readStdin()),
  env: process.env,
}).then((code) => {
  process.exitCode = code;
});
