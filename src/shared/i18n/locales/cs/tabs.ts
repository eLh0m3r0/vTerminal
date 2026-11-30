import type { LocaleOf } from '../../types';
import type en from '../en/tabs';

export default {
  barLabel: 'Karty',
  newTab: 'Nová karta',
  close: 'Zavřít kartu',
  allTabs: 'Všechny karty ({count})',
  untitled: 'Terminál',
  unread: 'Nový výstup',
  bell: 'Zvonek',
  limitReached:
    'Pracovní prostor může mít nejvýše {count} karet. Chcete-li otevřít další, některou zavřete.',
  otherMachine:
    'Kartu nelze přesunout do „{name}“: tento pracovní prostor je na jiném počítači než terminály a soubory karty.',
  renamePlaceholder: 'Název karty',
} satisfies LocaleOf<typeof en>;
