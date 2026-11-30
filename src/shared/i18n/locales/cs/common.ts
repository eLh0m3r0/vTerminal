import type { LocaleOf } from '../../types';
import type en from '../en/common';

export default {
  appName: 'vTerminal',
  ok: 'OK',
  cancel: 'Zrušit',
  close: 'Zavřít',
  rename: 'Přejmenovat',
  done: 'Hotovo',
  dismiss: 'Zavřít',
  loading: 'Načítání…',
  untitled: 'Bez názvu',
  moreActions: 'Další akce',
  more: 'Další',
} satisfies LocaleOf<typeof en>;
