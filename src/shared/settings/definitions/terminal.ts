import * as v from '../../schema';
import { setting } from '../define';

const fontWeight = v.oneOf([
  'normal',
  'bold',
  '100',
  '200',
  '300',
  '400',
  '500',
  '600',
  '700',
  '800',
  '900',
]);

export const terminalSettings = {
  /** Shell executable; empty = the user's login shell. */
  'terminal.shell': setting(v.string({ max: 4096 }), ''),
  'terminal.shellIntegration': setting(v.boolean(), true),
  'terminal.fontFamily': setting(
    v.string({ min: 1, max: 500 }),
    '"SF Mono", Menlo, Monaco, monospace',
  ),
  'terminal.fontSize': setting(v.number({ min: 6, max: 72 }), 13),
  'terminal.fontWeight': setting(fontWeight, 'normal'),
  'terminal.fontWeightBold': setting(fontWeight, 'bold'),
  'terminal.lineHeight': setting(v.number({ min: 0.8, max: 3 }), 1.2),
  'terminal.letterSpacing': setting(v.number({ min: -5, max: 10 }), 0),
  'terminal.cursorStyle': setting(v.oneOf(['block', 'bar', 'underline']), 'block'),
  'terminal.cursorBlink': setting(v.boolean(), false),
  'terminal.scrollback': setting(v.number({ int: true, min: 0, max: 1_000_000 }), 10_000),
  /** Use ⌥ as Meta (sends ESC-prefixed keys) instead of typing special characters. */
  'terminal.optionAsMeta': setting(v.boolean(), false),
  'terminal.copyOnSelect': setting(v.boolean(), false),
  'terminal.confirmMultilinePaste': setting(v.boolean(), true),
  /**
   * OSC 52: programs (also on remote hosts) may write the clipboard — only from the focused,
   * visible terminal and never more than 1 MiB. `ask` (default) shows what would be copied and
   * offers "Always Allow": the clipboard is the next paste into any app, so a program setting it
   * must be the user's decision once; tmux/vim users allow it in one click. Reading: never.
   */
  'terminal.clipboardWrite': setting(v.oneOf(['allow', 'ask', 'deny']), 'ask'),
  /** `auto`: WebGL for visible terminals with DOM fallback. `off`: always DOM. */
  'terminal.gpuAcceleration': setting(v.oneOf(['auto', 'off']), 'auto'),
  /**
   * Text is drawn with at least this contrast against its cell background (xterm adjusts the
   * colour where a program's choice would be unreadable); 1 = colours exactly as sent.
   */
  'terminal.minimumContrastRatio': setting(v.number({ min: 1, max: 21 }), 4.5),
  'terminal.closeOnCleanExit': setting(v.boolean(), false),
  /** Where File › New Terminal (a loose terminal, no workspace) starts. */
  'terminal.newTerminalFolder': setting(v.oneOf(['home', 'workspace', 'custom']), 'home'),
  /** The folder for `custom` (`~/` allowed); home when it does not exist. */
  'terminal.newTerminalCustomFolder': setting(v.string({ max: 4096 }), ''),
};
