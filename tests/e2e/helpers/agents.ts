/**
 * Fake AI agents for E2E: a clone of the test runner's own Node binary named like an agent (so
 * the terminal's foreground process really is called `claude` / `codex`), running a script that
 * imitates an agent's terminal behaviour. Never a real agent, never a prompt.
 */
import { constants, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPT = String.raw`
const mode = process.argv[2] ?? 'heuristic';
const write = (text) => process.stdout.write(text);
const status = (state, extra = '') =>
  write('\x1b]7501;state=' + state + ':app=claude-code' + extra + '\x07');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

async function spin(ms) {
  const end = Date.now() + ms;
  let i = 0;
  while (Date.now() < end) {
    write('\r' + frames[i++ % frames.length] + ' Working… ' + Math.round((end - Date.now()) / 100));
    await sleep(80);
  }
  write('\r\x1b[2K');
}

process.stdin.setRawMode?.(true);
process.stdin.resume();
// Any key ends the agent (like quitting it); terminal replies (ESC …, e.g. the answer to the
// status-protocol probe) are not keys.
process.stdin.on('data', (data) => {
  if (data[0] === 0x1b) return;
  if (mode === 'protocol') status('clear');
  write('\r\nbye\r\n');
  process.exit(0);
});

// The test asks an agent to quit without typing into it (which would make it "watched").
const quitFile = require('node:path').join(__dirname, 'quit-' + require('node:path').basename(process.execPath));
setInterval(() => {
  if (require('node:fs').existsSync(quitFile)) {
    if (mode === 'protocol') status('clear');
    process.exit(0);
  }
}, 200);

(async () => {
  write('fake agent (' + mode + ')\r\n> ');
  if (mode === 'protocol') {
    // Program Status Protocol, as Claude Code speaks it once the terminal answers the probe.
    write('\x1b]7501;?\x07');
    await sleep(300);
    status('idle');
    await sleep(800);
    status('working');
    await spin(2500);
    status('blocked', ':kind=permission:msg=' + b64('Allow Bash(rm -rf build)?'));
    write('Allow Bash(rm -rf build)? [y/n] ');
  } else {
    // Startup drawing, then sustained output (work), then quiet (waiting for input).
    await sleep(3500);
    await spin(4000);
    write('Done. What next?\r\n> ');
  }
  await new Promise(() => {});
})();
`;

export interface FakeAgents {
  /** Directory with the `claude` / `codex` executables and the behaviour script. */
  readonly dir: string;
  /** Shell command line that starts a fake agent in the given mode. */
  command(name: 'claude' | 'codex', mode: 'heuristic' | 'protocol'): string;
  /** Makes the running agent of that name exit by itself. */
  quit(name: 'claude' | 'codex'): void;
}

export function installFakeAgents(home: string): FakeAgents {
  const dir = join(home, 'agents');
  mkdirSync(dir, { recursive: true });
  for (const name of ['claude', 'codex']) {
    const target = join(dir, name);
    // APFS clone: instant and takes no space; the clone keeps Node's own code signature.
    if (!existsSync(target)) copyFileSync(process.execPath, target, constants.COPYFILE_FICLONE);
  }
  writeFileSync(join(dir, 'agent.js'), SCRIPT);
  return {
    dir,
    command: (name, mode) => `${join(dir, name)} ${join(dir, 'agent.js')} ${mode}`,
    quit: (name) => {
      writeFileSync(join(dir, `quit-${name}`), '');
    },
  };
}
