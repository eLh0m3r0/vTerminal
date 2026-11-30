import type { LocaleOf } from '../../types';
import type en from '../en/preview';

export default {
  titleSuffix: '{name} (náhled)',
  mode: {
    label: 'Zobrazení',
    preview: 'Náhled',
    split: 'Vedle sebe',
    source: 'Zdroj',
  },
  markdown: {
    label: 'Náhled Markdownu {name}',
    empty: 'Dokument je prázdný.',
    remoteImage: 'Vzdálený obrázek nebyl načten: {url}',
    linkHint: 'Kliknutím otevřete {url} v prohlížeči',
  },
  image: {
    label: 'Obrázek {name}',
    fit: 'Přizpůsobit',
    actualSize: 'Skutečná velikost',
    zoomIn: 'Přiblížit',
    zoomOut: 'Oddálit',
    zoom: '{percent} %',
    dimensions: '{width} × {height} px',
    failed: 'Obrázek se nepodařilo zobrazit. Může být poškozený nebo v nepodporovaném formátu.',
    editSource: 'Upravit jako text',
  },
  pdf: {
    label: 'PDF {name}',
    loading: 'Načítání PDF…',
    failed: 'PDF se nepodařilo zobrazit: {message}',
    previous: 'Předchozí stránka',
    next: 'Další stránka',
    page: 'Stránka',
    pageOf: 'z {count}',
    pageLabel: 'Stránka {page}',
    zoomIn: 'Přiblížit',
    zoomOut: 'Oddálit',
    fitWidth: 'Přizpůsobit šířce',
    zoom: '{percent} %',
    passwordProtected: 'PDF je chráněné heslem a nelze ho zobrazit.',
  },
  toolbar: 'Nástroje náhledu',
  openPreviewOf: 'Otevřít náhled souboru {name}',
} satisfies LocaleOf<typeof en>;
