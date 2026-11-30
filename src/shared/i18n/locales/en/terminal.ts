import { plural, type MessageTree } from '../../types';

export default {
  restore: {
    reattached: 'Session still running — reattached',
    restored: 'Restored — previous process ended',
    recovered: 'Recovered – this session was in no workspace',
  },
  pathMissing: '{path} does not exist.',
  find: {
    label: 'Find in terminal',
    placeholder: 'Find',
    next: 'Next match',
    previous: 'Previous match',
    caseSensitive: 'Match case',
    wholeWord: 'Match whole word',
    regex: 'Use regular expression',
    close: 'Close find',
    noResults: 'No results',
    results: plural({ one: '{index} of {count}', other: '{index} of {count}' }),
    tooMany: '{index} of 1000+',
  },
  exit: {
    code: 'Process exited with code {code}',
    signal: 'Process terminated by signal {signal}',
    unknown: 'Process exited',
    restart: 'Restart',
    close: 'Close',
  },
  restoredBanner: 'Session restored · {time}',
  starting: 'Starting shell…',
  inputDropped: plural({
    one: '{count} character typed while the session was unavailable was not sent: the session started anew.',
    other:
      '{count} characters typed while the session was unavailable were not sent: the session started anew.',
  }),
  startFailed: 'The terminal could not be started: {message}',
  paste: {
    title: 'Paste multiple lines?',
    message: plural({
      one: 'The clipboard contains {count} line.',
      other: 'The clipboard contains {count} lines. Each line may run as a command.',
    }),
    confirm: 'Paste',
    runsTitle: 'Paste and run?',
    runsMessage: 'The text ends with a line break, so the shell runs it as soon as it is pasted.',
  },
  clipboardWrite: {
    message: 'A program in the terminal wants to copy text to the clipboard',
    detail: plural({
      one: '“{preview}” ({count} character). The next paste anywhere would insert it.',
      other: '“{preview}” ({count} characters). The next paste anywhere would insert it.',
    }),
    allow: 'Allow',
    always: 'Always Allow',
    deny: 'Don’t Allow',
  },
  link: { hint: '⌘-click to open' },
  lastCommandFailed: 'Last command exited with {code}',
  ariaLabel: 'Terminal {title}',
} as const satisfies MessageTree;
