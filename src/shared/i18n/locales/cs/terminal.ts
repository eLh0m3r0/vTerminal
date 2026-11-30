import { plural, type LocaleOf } from '../../types';
import type en from '../en/terminal';

export default {
  restore: {
    reattached: 'Relace stále běží – znovu připojeno',
    restored: 'Obnoveno – předchozí proces skončil',
    recovered: 'Obnoveno – relace nebyla v žádném pracovním prostoru',
  },
  pathMissing: '{path} neexistuje.',
  find: {
    label: 'Hledat v terminálu',
    placeholder: 'Hledat',
    next: 'Další výskyt',
    previous: 'Předchozí výskyt',
    caseSensitive: 'Rozlišovat velikost písmen',
    wholeWord: 'Celá slova',
    regex: 'Regulární výraz',
    close: 'Zavřít hledání',
    noResults: 'Žádné výsledky',
    results: plural({
      one: '{index} z {count}',
      few: '{index} ze {count}',
      many: '{index} z {count}',
      other: '{index} z {count}',
    }),
    tooMany: '{index} z 1000+',
  },
  exit: {
    code: 'Proces skončil s kódem {code}',
    signal: 'Proces byl ukončen signálem {signal}',
    unknown: 'Proces skončil',
    restart: 'Restartovat',
    close: 'Zavřít',
  },
  restoredBanner: 'Relace obnovena · {time}',
  starting: 'Spouštění shellu…',
  inputDropped: plural({
    one: '{count} znak napsaný, když relace nebyla dostupná, se neodeslal: relace začala znovu.',
    few: '{count} znaky napsané, když relace nebyla dostupná, se neodeslaly: relace začala znovu.',
    many: '{count} znaku napsaného, když relace nebyla dostupná, se neodeslalo: relace začala znovu.',
    other:
      '{count} znaků napsaných, když relace nebyla dostupná, se neodeslalo: relace začala znovu.',
  }),
  startFailed: 'Terminál se nepodařilo spustit: {message}',
  paste: {
    title: 'Vložit více řádků?',
    message: plural({
      one: 'Schránka obsahuje {count} řádek.',
      few: 'Schránka obsahuje {count} řádky. Každý řádek se může spustit jako příkaz.',
      many: 'Schránka obsahuje {count} řádku. Každý řádek se může spustit jako příkaz.',
      other: 'Schránka obsahuje {count} řádků. Každý řádek se může spustit jako příkaz.',
    }),
    confirm: 'Vložit',
    runsTitle: 'Vložit a spustit?',
    runsMessage: 'Text končí zalomením řádku, takže ho shell po vložení rovnou spustí.',
  },
  clipboardWrite: {
    message: 'Program v terminálu chce zkopírovat text do schránky',
    detail: plural({
      one: '„{preview}“ ({count} znak). Kdekoli příště vložíte, vloží se tento text.',
      few: '„{preview}“ ({count} znaky). Kdekoli příště vložíte, vloží se tento text.',
      many: '„{preview}“ ({count} znaku). Kdekoli příště vložíte, vloží se tento text.',
      other: '„{preview}“ ({count} znaků). Kdekoli příště vložíte, vloží se tento text.',
    }),
    allow: 'Povolit',
    always: 'Vždy povolit',
    deny: 'Nepovolit',
  },
  link: { hint: 'Otevřete kliknutím s klávesou ⌘' },
  lastCommandFailed: 'Poslední příkaz skončil s kódem {code}',
  ariaLabel: 'Terminál {title}',
} satisfies LocaleOf<typeof en>;
