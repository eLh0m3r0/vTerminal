import { plural, type LocaleOf } from '../../types';
import type en from '../en/workspaces';

export default {
  sidebarLabel: 'Pracovní prostory',
  actionBar: 'Akce aplikace',
  add: 'Přidat pracovní prostor',
  collapseSidebar: 'Sbalit postranní panel',
  expandSidebar: 'Rozbalit postranní panel',
  expand: 'Zobrazit karty',
  collapse: 'Skrýt karty',
  menu: 'Akce pracovního prostoru',
  color: 'Barva',
  colors: {
    blue: 'Modrá',
    teal: 'Modrozelená',
    green: 'Zelená',
    yellow: 'Žlutá',
    orange: 'Oranžová',
    red: 'Červená',
    pink: 'Růžová',
    purple: 'Fialová',
    gray: 'Šedá',
  },
  limitReached:
    'Otevřít lze nejvýše {count} pracovních prostorů. Chcete-li otevřít další, některý zavřete.',
  moveUp: 'Posunout nahoru',
  moveDown: 'Posunout dolů',
  tabCount: plural({
    one: '{count} karta',
    few: '{count} karty',
    many: '{count} karty',
    other: '{count} karet',
  }),
  terminals: {
    title: 'Terminály',
    new: 'Nový terminál',
    label: 'Terminály mimo pracovní prostory',
    folderMissing: '{path} neexistuje, terminál se spustí v domovské složce.',
  },
  empty: {
    title: 'Zatím žádné pracovní prostory',
    body: 'Pracovní prostor je složka s vlastními terminály a rozvržením.',
    action: 'Otevřít složku…',
    ssh: 'Připojit se přes SSH…',
    dropHint: 'Nebo sem přetáhněte složku z Finderu.',
    dropLabel: 'Otevřít jako pracovní prostor',
  },
  noTabs: {
    title: '{name} nemá žádné karty',
    body: 'Spusťte terminál ve složce {path}.',
    action: 'Nový terminál',
  },
  pickFolderTitle: 'Otevřít složku jako pracovní prostor',
  pickFolderButton: 'Otevřít',
  rootMissing: 'Složka {path} už neexistuje.',
  broadRoot: {
    message: 'Otevřít „{path}“ jako pracovní prostor?',
    messageRemote: 'Otevřít celý server {host} jako pracovní prostor?',
    reason: {
      disk: '„{path}“ je celý disk.',
      home: '„{path}“ je vaše domovská složka – jsou v ní vaše dokumenty, klíče i data aplikací.',
      aboveHome: '„{path}“ obsahuje vaši domovskou složku i složky ostatních uživatelů.',
      topLevel: '„{path}“ je systémová složka, ne projekt.',
    },
    detail:
      'Průzkumník, hledání i rychlé otevření tohoto pracovního prostoru zahrnou vše, co v ní je, a soubory kdekoli uvnitř z něj půjde otevřít, upravit, přejmenovat, přesunout nebo smazat. Pro pracovní prostor je obvykle lepší složka projektu.',
    confirm: 'Otevřít jako pracovní prostor',
  },
} satisfies LocaleOf<typeof en>;
