import { defineCommands } from '../types';

/** Editor, previews, diffs, search and quick open (track M2b). */
export const editorCommands = defineCommands([
  {
    id: 'search.quickOpen',
    titleKey: 'commands.search.quickOpen',
    keybindings: ['Cmd+P'],
    menu: { section: 'file', group: 1 },
  },
  {
    id: 'search.inWorkspace',
    titleKey: 'commands.search.inWorkspace',
    keybindings: ['Shift+Cmd+F'],
    when: ['hasTab', 'hasFolder'],
    menu: { section: 'file', group: 1 },
  },
  {
    id: 'editor.save',
    titleKey: 'commands.editor.save',
    keybindings: ['Cmd+S'],
    when: ['activeEditor'],
    menu: { section: 'file', group: 3.5 },
  },
  {
    id: 'editor.saveAll',
    titleKey: 'commands.editor.saveAll',
    keybindings: ['Alt+Cmd+S'],
    menu: { section: 'file', group: 3.5 },
  },
  {
    id: 'editor.revert',
    titleKey: 'commands.editor.revert',
    keybindings: [],
    when: ['activeEditor'],
    menu: { section: 'file', group: 3.5 },
    destructive: true,
  },
  {
    id: 'editor.copyPath',
    titleKey: 'commands.editor.copyPath',
    keybindings: [],
    when: ['activeFile'],
    menu: { section: 'editor', group: 3 },
  },
  {
    id: 'editor.revealInFinder',
    titleKey: 'commands.editor.revealInFinder',
    keybindings: [],
    when: ['activeFile'],
    menu: { section: 'editor', group: 3 },
  },
  {
    id: 'editor.revealInExplorer',
    titleKey: 'commands.editor.revealInExplorer',
    keybindings: [],
    when: ['activeFile'],
    menu: { section: 'editor', group: 3 },
  },
  {
    id: 'editor.gotoLine',
    titleKey: 'commands.editor.gotoLine',
    keybindings: ['Ctrl+G'],
    when: ['activeEditor'],
    menu: { section: 'editor', group: 1 },
  },
  {
    id: 'editor.toggleWordWrap',
    titleKey: 'commands.editor.toggleWordWrap',
    keybindings: ['Alt+Z'],
    when: ['activeEditor'],
    menu: { section: 'editor', group: 1, checkedBy: 'editor.wordWrap' },
  },
  {
    // Markdown: Source ⇄ Preview in place (the same item, no second pane).
    id: 'editor.openPreview',
    titleKey: 'commands.editor.openPreview',
    keybindings: ['Shift+Cmd+V'],
    when: ['activeEditor'],
    menu: { section: 'editor', group: 2 },
  },
  {
    id: 'editor.previewSideBySide',
    titleKey: 'commands.editor.previewSideBySide',
    keybindings: ['Alt+Cmd+V'],
    when: ['activeEditor'],
    menu: { section: 'editor', group: 2 },
  },
  {
    id: 'editor.openChanges',
    titleKey: 'commands.editor.openChanges',
    keybindings: [],
    when: ['activeEditor'],
    menu: { section: 'editor', group: 2 },
  },
]);
