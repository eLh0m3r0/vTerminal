import type { LocaleOf } from '../../types';
import type en from '../en/menu';

export default {
  app: {
    about: 'O aplikaci vTerminal',
    services: 'Služby',
    hide: 'Skrýt vTerminal',
    hideOthers: 'Skrýt ostatní',
    showAll: 'Zobrazit vše',
  },
  file: 'Soubor',
  edit: {
    title: 'Úpravy',
    undo: 'Zpět',
    redo: 'Znovu',
    cut: 'Vyjmout',
    copy: 'Kopírovat',
    paste: 'Vložit',
    selectAll: 'Vybrat vše',
  },
  view: {
    title: 'Zobrazení',
    appearance: 'Vzhled',
    appearanceSystem: 'Podle systému',
    appearanceLight: 'Světlý',
    appearanceDark: 'Tmavý',
    language: 'Jazyk',
    languageSystem: 'Jazyk systému',
    fullScreen: 'Zapnout/vypnout režim celé obrazovky',
    devTools: 'Vývojářské nástroje',
    explorer: 'Průzkumník',
  },
  editor: 'Editor',
  pane: 'Podokno',
  terminal: 'Terminál',
  window: {
    title: 'Okno',
    minimize: 'Minimalizovat',
    zoom: 'Zvětšit',
    front: 'Převést vše do popředí',
    selectTab: 'Vybrat kartu',
    selectWorkspace: 'Vybrat pracovní prostor',
  },
  help: 'Nápověda',
} satisfies LocaleOf<typeof en>;
