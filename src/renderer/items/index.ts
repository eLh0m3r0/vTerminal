/** Registers every pane item type. One line per type. */
import { diffItemType } from '../features/diff/item';
import { editorItemType } from '../features/editor/item';
import { previewItemType } from '../features/preview/item';
import { searchItemType } from '../features/search/item';
import { terminalItemType } from '../features/terminal/item';
import { registerItemType } from './registry';

export function registerItemTypes(): void {
  registerItemType(terminalItemType);
  registerItemType(editorItemType);
  registerItemType(previewItemType);
  registerItemType(diffItemType);
  registerItemType(searchItemType);
}
