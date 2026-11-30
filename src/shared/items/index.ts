/**
 * Item types that can live in a pane. Each type owns one file in this folder with the schema of
 * its persisted props; this index is the only place that lists them (one line per type).
 */
import * as v from '../schema';
import { diffItemProps } from './diff';
import { editorItemProps } from './editor';
import { previewItemProps } from './preview';
import { searchItemProps } from './search';
import { terminalItemProps } from './terminal';

export const itemPropsSchemas = {
  terminal: terminalItemProps,
  editor: editorItemProps,
  preview: previewItemProps,
  diff: diffItemProps,
  search: searchItemProps,
} as const;

export type ItemPropsMap = {
  [K in keyof typeof itemPropsSchemas]: v.Infer<(typeof itemPropsSchemas)[K]>;
};
export type ItemType = keyof ItemPropsMap;

export type PaneItemOf<K extends ItemType> = {
  readonly id: string;
  readonly type: K;
  readonly props: ItemPropsMap[K];
};
export type PaneItem = { [K in ItemType]: PaneItemOf<K> }[ItemType];

function itemSchema<K extends ItemType>(type: K): v.Schema<PaneItemOf<K>> {
  return v.object({
    id: v.id(),
    type: v.literal(type),
    props: itemPropsSchemas[type] as v.Schema<ItemPropsMap[K]>,
  });
}

export const paneItemSchema: v.Schema<PaneItem> = v.tagged('type', {
  terminal: itemSchema('terminal'),
  editor: itemSchema('editor'),
  preview: itemSchema('preview'),
  diff: itemSchema('diff'),
  search: itemSchema('search'),
});
