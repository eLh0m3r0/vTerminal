import type { LocaleOf } from '../../types';
import type en from '../en/savedCommands';

export default {
  menuLabel: 'Uložené příkazy',
  empty: 'Žádné uložené příkazy',
  folderMissing: 'Složka {path} příkazu „{name}“ neexistuje, příkaz se proto nespustil.',
} satisfies LocaleOf<typeof en>;
