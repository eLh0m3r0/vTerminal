/**
 * Shell-escaping of paths inserted into a terminal (drag and drop). Plain paths stay readable
 * (`/Users/me/My\ File.txt`, like Terminal.app); control characters use ANSI-C quoting for
 * POSIX shells (`$'a\nb'`) and fish's own escapes.
 */
export type ShellFlavor = 'posix' | 'fish';

export function shellFlavor(shellPath: string): ShellFlavor {
  const name = shellPath.slice(shellPath.lastIndexOf('/') + 1).replace(/^-/, '');
  return name === 'fish' ? 'fish' : 'posix';
}

/**
 * Characters that never need escaping anywhere in a word. Shells only give special meaning to
 * ASCII punctuation, so every printable non-ASCII character (accents, CJK, emoji) stays as is.
 */
// eslint-disable-next-line no-control-regex -- the range means "any non-ASCII character"
const SAFE_CHAR = /[A-Za-z0-9_\-./:@%+,]|[^\u0000-\u007f]/u;
/** fish treats only these as special (escaping others would leave a literal backslash). */
const FISH_SPECIAL = new Set([...'$\\*?~%#(){}[]<>^&|;"\' ']);
// eslint-disable-next-line no-control-regex -- control characters are what triggers quoting
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** UTF-8 bytes as \xHH escapes (understood by bash 3.2, zsh and fish alike). */
function hex(char: string): string {
  return [...new TextEncoder().encode(char)]
    .map((byte) => `\\x${byte.toString(16).padStart(2, '0')}`)
    .join('');
}

function controlEscape(char: string): string {
  if (char === '\n') return '\\n';
  if (char === '\t') return '\\t';
  if (char === '\r') return '\\r';
  return hex(char);
}

function escapePosix(word: string): string {
  if (CONTROL.test(word)) {
    let body = '';
    for (const char of word) {
      if (char === '\\' || char === "'") body += `\\${char}`;
      else if (CONTROL.test(char)) body += controlEscape(char);
      else body += char;
    }
    return `$'${body}'`;
  }
  let out = '';
  for (const char of word) out += SAFE_CHAR.test(char) ? char : `\\${char}`;
  return out;
}

function escapeFish(word: string): string {
  let out = '';
  for (const char of word) {
    if (CONTROL.test(char)) out += controlEscape(char);
    else if (FISH_SPECIAL.has(char)) out += `\\${char}`;
    else out += char;
  }
  return out;
}

/** One path as a single shell word. A relative path starting with "-" is prefixed with "./". */
export function shellEscape(path: string, flavor: ShellFlavor = 'posix'): string {
  if (path === '') return "''";
  const word = path.startsWith('-') ? `./${path}` : path;
  return flavor === 'fish' ? escapeFish(word) : escapePosix(word);
}

/** Paths joined for insertion at the prompt, with a trailing space like Terminal.app. */
export function shellEscapeAll(paths: readonly string[], flavor: ShellFlavor = 'posix'): string {
  return `${paths.map((path) => shellEscape(path, flavor)).join(' ')} `;
}
