import type { LocaleOf } from '../../types';
import type en from '../en/shell';

export default {
  statusBar: {
    label: 'Stavový řádek',
    session: {
      running: 'Proces {process} běží',
      exited: 'Proces {process} skončil',
      runningShort: 'běží',
      exitedShort: 'ukončeno',
    },
    copyPath: 'Kopírovat cestu',
    revealInFinder: 'Zobrazit ve Finderu',
    copyBranch: 'Kopírovat název větve',
    size: '{cols}×{rows}',
  },
  rightSidebar: {
    label: 'Pravý postranní panel',
    title: 'Průzkumník',
    hide: 'Skrýt postranní panel',
  },
  resizeSidebar: 'Změnit šířku postranního panelu',
  toasts: { label: 'Hlášení', count: '×{count}' },
} satisfies LocaleOf<typeof en>;
