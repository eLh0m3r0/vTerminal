import type { LocaleOf } from '../../types';
import type en from '../en/diff';

export default {
  title: {
    head: '{name} (změny)',
    disk: '{name} (neuložené ↔ disk)',
  },
  label: 'Změny v souboru {name}',
  side: {
    head: 'HEAD',
    workingTree: 'Pracovní strom',
    disk: 'Na disku',
    buffer: 'Vaše neuložená verze',
  },
  layout: {
    label: 'Rozložení rozdílů',
    split: 'Vedle sebe',
    unified: 'Pod sebou',
  },
  state: {
    loading: 'Načítání změn…',
    notARepo: 'Soubor není v repozitáři gitu, takže ho není s čím porovnat.',
    noGit: 'Na tomto počítači není git k dispozici.',
    added: 'Nový soubor – v HEAD zatím není.',
    deleted: 'Soubor byl v pracovním stromu smazán.',
    binary: 'Binární soubory nelze porovnat.',
    identical: 'Oproti HEAD žádné změny.',
    identicalDisk: 'Vaše verze a soubor na disku jsou shodné.',
    failed: 'Změny se nepodařilo načíst: {message}',
    notOpen: 'Soubor už není otevřený v editoru.',
    tooLarge: 'Soubor je příliš velký na porovnání.',
  },
  stats: '+{added} −{removed}',
  openFile: 'Otevřít soubor',
  useDisk: 'Použít verzi z disku',
  keepMine: 'Ponechat mou verzi',
} satisfies LocaleOf<typeof en>;
