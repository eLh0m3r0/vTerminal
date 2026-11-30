import type { LocaleOf } from '../../types';
import type en from '../en/items';

export default {
  editor: { title: 'Editor' },
  preview: { title: 'Náhled' },
  diff: { title: 'Rozdíly' },
  search: { title: 'Hledání' },
  settings: { title: 'Nastavení' },
  placeholder: {
    heading: '{type} zatím není k dispozici',
    body: 'Tento typ položky přinese některá z příštích verzí aplikace vTerminal.',
  },
} satisfies LocaleOf<typeof en>;
