import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { shellEscape, shellEscapeAll, shellFlavor } from '@shared/explorer/shellEscape';

const NASTY = [
  '/Users/me/plain/file.txt',
  '/Users/me/My File.txt',
  "/tmp/it's here",
  '/tmp/"double"',
  '/tmp/$HOME and $(date) and `id`',
  '/tmp/semi;colon&amp|pipe',
  '/tmp/glob*?[x]{a,b}',
  '/tmp/hash#bang!',
  '/tmp/~tilde/=equals/^caret',
  '/tmp/back\\slash',
  '/tmp/new\nline',
  '/tmp/tab\there',
  '/tmp/ünïcödé/日本語/😀 emoji.md',
  '/tmp/parens (1).txt',
  '/tmp/<angle>',
  '-leading-dash',
  '/tmp/trailing space ',
  '/tmp/\u0085next-line',
];

/** What the shell sees after parsing the escaped word (printed without interpretation). */
function roundTrip(shell: string, word: string): string {
  return execFileSync(shell, ['-c', `printf '%s' ${word}`], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
  });
}

function fishPath(): string | null {
  for (const candidate of ['/opt/homebrew/bin/fish', '/usr/local/bin/fish'])
    if (existsSync(candidate)) return candidate;
  return null;
}

describe('shellEscape', () => {
  it('leaves plain paths readable and escapes like Terminal.app', () => {
    expect(shellEscape('/Users/me/plain/file.txt')).toBe('/Users/me/plain/file.txt');
    expect(shellEscape('/Users/me/My File.txt')).toBe('/Users/me/My\\ File.txt');
    expect(shellEscape("/tmp/it's")).toBe("/tmp/it\\'s");
    expect(shellEscape('/tmp/日本語 😀')).toBe('/tmp/日本語\\ 😀');
    expect(shellEscape('/tmp/new\nline')).toBe("$'/tmp/new\\nline'");
    expect(shellEscape('-x')).toBe('./-x');
    expect(shellEscape('')).toBe("''");
  });

  it('joins several paths with a trailing space', () => {
    expect(shellEscapeAll(['/a b', '/c'])).toBe('/a\\ b /c ');
  });

  it('picks the flavour from the shell path', () => {
    expect(shellFlavor('/bin/zsh')).toBe('posix');
    expect(shellFlavor('/opt/homebrew/bin/fish')).toBe('fish');
    expect(shellFlavor('-fish')).toBe('fish');
    expect(shellFlavor('/bin/bash')).toBe('posix');
  });

  for (const shell of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    it(`round-trips nasty paths through ${shell}`, () => {
      for (const path of NASTY) {
        const expected = path.startsWith('-') ? `./${path}` : path;
        // /bin/sh (bash 3.2 in POSIX mode) has no $'…'; control characters only matter for zsh/bash.
        if (shell === '/bin/sh' && /[\n\t\u0085]/.test(path)) continue;
        expect(roundTrip(shell, shellEscape(path)), path).toBe(expected);
      }
    });
  }

  const fish = fishPath();
  it.runIf(fish !== null)('round-trips nasty paths through fish', () => {
    for (const path of NASTY) {
      const expected = path.startsWith('-') ? `./${path}` : path;
      expect(roundTrip(fish as string, shellEscape(path, 'fish')), path).toBe(expected);
    }
  });
});
