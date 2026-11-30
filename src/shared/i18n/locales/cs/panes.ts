import type { LocaleOf } from '../../types';
import type en from '../en/panes';

export default {
  noRoomBeside: 'Vedle tohoto podokna už není místo pro další (každé potřebuje {width} px).',
  noRoomBelow: 'Pod tímto podoknem už není místo pro další.',
  splitAnyway: 'Přesto rozdělit',
  morePanes: {
    left: 'Zobrazit skrytá podokna vlevo',
    right: 'Zobrazit skrytá podokna vpravo',
    up: 'Zobrazit skrytá podokna nahoře',
    down: 'Zobrazit skrytá podokna dole',
  },
  noRoomToSplit:
    'Vedle terminálu nebylo místo (obě podokna potřebují {width} px), proto se položka otevřela ve stejném podokně.',
  openToSideAnyway: 'Přesto otevřít vedle',
  noFileWorkspace:
    'Soubory se otevírají v pracovním prostoru se složkou na tomto počítači. Nejdřív otevřete složku.',
  actions: 'Akce podokna',
  areaLabel: 'Podokna',
  zoomed: 'Maximalizováno',
  unzoom: 'Obnovit rozvržení',
  closeItem: 'Zavřít {title}',
  divider: 'Změnit velikost podoken',
  dropCenter: 'Přesunout sem',
  dropInsertPath: 'Vložit cestu',
  dropOpenHere: 'Otevřít zde',
  dropLeft: 'Rozdělit vlevo',
  dropRight: 'Rozdělit vpravo',
  dropTop: 'Rozdělit nahoru',
  dropBottom: 'Rozdělit dolů',
  itemLoading: 'Načítání…',
  itemFailed: 'Tuto položku se nepodařilo načíst.',
  modified: 'Neuložené změny',
} satisfies LocaleOf<typeof en>;
