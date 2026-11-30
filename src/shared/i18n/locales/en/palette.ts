import type { MessageTree } from '../../types';

/** Command palette (⇧⌘P). */
export default {
  label: 'Command palette',
  placeholder: 'Type a command',
  themePlaceholder: 'Choose a theme (↑↓ to preview)',
  languagePlaceholder: 'Choose a language',
  noResults: 'No command matches “{query}”.',
  unavailable: 'Not available here',
  groups: {
    recent: 'Recently used',
    commands: 'Commands',
    goto: 'Go to',
    dark: 'Dark themes',
    light: 'Light themes',
  },
  workspace: 'Workspace',
  tab: 'Tab in {workspace}',
  current: 'Current',
  switchesAppearance: 'Switches to {appearance} appearance',
  appearance: { dark: 'dark', light: 'light' },
  languageSystem: 'System language',
  hint: '↑↓ to move · ↩ to run · Esc to close',
} as const satisfies MessageTree;
